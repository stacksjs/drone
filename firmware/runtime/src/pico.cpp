#include "runtime.hpp"
#include "wire.hpp"
#include "pico/stdlib.h"
#include "pico/rand.h"
#include "hardware/irq.h"
#include "hardware/sync.h"
#include "hardware/uart.h"
#include "hardware/watchdog.h"
#include <new>
#if DRONE_SENSOR_BENCH
#include "pico_sensors.hpp"
#endif
#if DRONE_DELTA_BENCH
#include "imu_delta.hpp"
#endif

namespace {
constexpr uint output_pin = 15, trace_pin = 16;
#if DRONE_SENSOR_BENCH
// 128-byte DS telemetry + 64-byte DR handshake/reply needs >115200 to stay inside the 20 ms RTT anchor budget.
constexpr uint baud = 460800;
#else
constexpr uint baud = 115200;
#endif
// Allocation-free IRQ-fed UART0 RX ring buffer prevents 32-byte PL011 FIFO overrun at 460800 baud (46 B/ms).
constexpr uint16_t rx_ring_size = 256, rx_ring_mask = rx_ring_size - 1;
volatile uint8_t rx_ring[rx_ring_size]{};
volatile uint16_t rx_head = 0, rx_tail = 0;
volatile bool rx_fault = false;

void on_uart0_rx() {
    auto* hw = uart_get_hw(uart0);
    while (uart_is_readable(uart0)) {
        const uint32_t dr = hw->dr;
        if (rx_fault) {
            hw->rsr = 0;
            continue;
        }
        if (dr & 0xf00u) {
            rx_fault = true;
            hw->rsr = 0;
            continue;
        }
        const uint16_t head = rx_head;
        const uint16_t next = uint16_t((head + 1u) & rx_ring_mask);
        if (next == rx_tail) {
            rx_fault = true;
            continue;
        }
        rx_ring[head] = uint8_t(dr & 0xffu);
        __dmb();
        rx_head = next;
    }
}

struct UartIO {
    bool readable() const {
        const bool avail = rx_head != rx_tail;
        if (avail) __dmb();
        return avail;
    }
    uint8_t read() {
        const uint16_t tail = rx_tail;
        __dmb();
        const uint8_t byte = rx_ring[tail];
        __dmb();
        rx_tail = uint16_t((tail + 1u) & rx_ring_mask);
        return byte;
    }
    bool take_fault() {
        if (!rx_fault) return false;
        const uint32_t saved = save_and_disable_interrupts();
        const bool had = rx_fault;
        rx_fault = false;
        if (had) {
            // Atomically drop pre-fault buffered RX bytes and drain PL011 RX FIFO so stale frames cannot execute.
            rx_tail = rx_head;
            auto* hw = uart_get_hw(uart0);
            while (uart_is_readable(uart0)) {
                (void)hw->dr;
            }
            hw->rsr = 0;
        }
        restore_interrupts(saved);
        return had;
    }
    bool writable() const { return uart_is_writable(uart0); }
    void write(uint8_t byte) { uart_putc_raw(uart0, char(byte)); }
};

// Keep kernel state in static BSS so memory-budget.ld accounts for it and main() stays well within the 4 KiB stack.
alignas(drone::Runtime) uint8_t runtime_storage[sizeof(drone::Runtime)]{};
drone::Wire wire_state{};
#if DRONE_SENSOR_BENCH
alignas(drone::PicoSensors) uint8_t sensors_storage[sizeof(drone::PicoSensors)]{};
#endif
#if DRONE_DELTA_BENCH
alignas(drone::DeltaBench) uint8_t deltas_storage[sizeof(drone::DeltaBench)]{};
#endif
}
int main() {
    // External 10k pulldown is required for neutral during reset/BOOTSEL.
    gpio_init(output_pin); gpio_put(output_pin, false); gpio_set_dir(output_pin, GPIO_OUT);
    gpio_init(trace_pin); gpio_put(trace_pin, false); gpio_set_dir(trace_pin, GPIO_OUT);
    uart_init(uart0, baud);
    gpio_set_function(0, GPIO_FUNC_UART); gpio_set_function(1, GPIO_FUNC_UART); gpio_pull_up(1);
    uart_set_hw_flow(uart0, false, false); uart_set_format(uart0, 8, 1, UART_PARITY_NONE);
    uart_set_fifo_enabled(uart0, true);
    auto boot = get_rand_64();
    if (!boot) boot = 1;
#if DRONE_SENSOR_BENCH
    auto& sensors = *new (sensors_storage) drone::PicoSensors(boot);
#endif
    // Drain any stale UART0 RX FIFO bytes before enabling interrupts so >51 ms sensor init never overflows rx_ring.
    {
        auto* hw = uart_get_hw(uart0);
        while (uart_is_readable(uart0)) (void)hw->dr;
        hw->rsr = 0;
    }
    irq_set_exclusive_handler(UART0_IRQ, on_uart0_rx);
    irq_set_enabled(UART0_IRQ, true);
    uart_set_irq_enables(uart0, true, false);
    const auto origin = time_us_64();
    auto& runtime = *new (runtime_storage) drone::Runtime(boot, watchdog_enable_caused_reboot(), origin);
#if DRONE_DELTA_BENCH
    auto& deltas = *new (deltas_storage) drone::DeltaBench(origin);
#endif
    auto& wire = wire_state;
    UartIO io;
    watchdog_enable(100, false);
    uint64_t next = origin + drone::period_us;
    uint32_t iterations = 0;
    bool fault_reported = false;
    while (true) {
        busy_wait_until(from_us_since_boot(next));
        const auto start = time_us_64();
        gpio_put(trace_pin, true);
        gpio_put(output_pin, false);  // There is no non-neutral output path.
        bool healthy = runtime.tick(start, start);
#if DRONE_DELTA_BENCH
        // The recorded maximum execution time and trace pulse now include this work.
        if (healthy && !runtime.faulted() && !deltas.poll(start)) {
            healthy = false;
            runtime.fault(drone::deadline_fault);
        }
#endif
        if (io.take_fault()) wire.on_rx_fault(runtime);
        wire.poll(runtime, start, io);
        if (io.take_fault()) wire.on_rx_fault(runtime);
#if DRONE_SENSOR_BENCH
        if (!runtime.faulted()) sensors.poll(start);
#endif
        const auto pre_report = time_us_64();
        bool completed = runtime.finish_tick(start, pre_report);
        if ((!completed || runtime.faulted()) && !fault_reported) {
            wire.response = true;
            fault_reported = true;
        }
#if DRONE_SENSOR_BENCH
        wire.report(runtime, pre_report, ++iterations % 100 == 0, !runtime.faulted() && sensors.has_pending());
        if (!runtime.faulted()) sensors.report(wire);
#else
        wire.report(runtime, pre_report, ++iterations % 100 == 0);
#endif
        wire.flush_tx(io);
        // Include CRC32 framing and UART TX inside the hard 500 us deadline check and max_execution_us.
        completed = runtime.finish_tick(start, time_us_64()) && completed;
        if ((!completed || runtime.faulted()) && !fault_reported) {
            wire.response = true;
            fault_reported = true;
        }
        gpio_put(trace_pin, false);
        if (healthy && completed) watchdog_update();
#if DRONE_WATCHDOG_TEST
        if (iterations == 2000) while (true) tight_loop_contents();
#endif
        // A late tick remains a latched fault; once faulted, preserve 1 kHz pacing instead of busy-spinning.
        next += drone::period_us;
        if (runtime.faulted() && next <= start) {
            next = start + drone::period_us;
        }
    }
}
