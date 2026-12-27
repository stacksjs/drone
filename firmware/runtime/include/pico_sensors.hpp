#pragma once
#include "sensors.hpp"
#include "wire.hpp"
#include "pico/stdlib.h"
#include "hardware/spi.h"
#include "hardware/i2c.h"
#include "hardware/uart.h"
namespace drone {
struct PicoImuBus {
    bool read(uint8_t reg, uint8_t* data, unsigned count) {
        uint8_t command = reg | 0x80;
        gpio_put(5, false);
        const bool wrote = spi_write_blocking(spi0, &command, 1) == 1;
        const int result = wrote ? spi_read_blocking(spi0, 0, data, count) : -1;
        gpio_put(5, true);
        // Satisfy ICM-42688-P minimum CS-high pulse width (t_CSH >= 500 ns) between frames.
        busy_wait_us(1);
        return wrote && result == int(count);
    }
    bool write(uint8_t reg, uint8_t value) {
        uint8_t bytes[2]{reg, value}; gpio_put(5, false);
        int result = spi_write_blocking(spi0, bytes, 2);
        gpio_put(5, true);
        busy_wait_us(1);
        return result == 2;
    }
    void wait_us(uint32_t us) { busy_wait_us(us); }
};
struct PicoBaroBus {
    // At 400 kHz (~22.5 us/byte plus start/stop overhead):
    // - 2-byte write takes ~72.5 us (110 us bound).
    // - Runtime status(1B) and data(6B) run on separate ticks (~128 us and ~248 us worst-case),
    //   leaving ample headroom below the 500 us hard tick deadline.
    // - Init 24-byte calibration read runs outside the scheduled loop (~568 us, 990 us bound).
    // Always terminate with STOP.
    bool needs_recovery = false;
    bool runtime_mode = false;
    static void release_line(uint pin) {
        gpio_set_dir(pin, GPIO_IN);
    }
    static void drive_low(uint pin) {
        gpio_put(pin, false);
        gpio_set_dir(pin, GPIO_OUT);
    }
    static void recover_bus() {
        // Release a slave holding SDA low after a reset mid-transaction (9 open-drain SCL clocks + STOP).
        gpio_init(8); gpio_init(9);
        gpio_pull_up(8); gpio_pull_up(9);
        release_line(8); release_line(9);
        busy_wait_us(5);
        for (unsigned pulse = 0; pulse < 9 && !gpio_get(8); ++pulse) {
            drive_low(9); busy_wait_us(5);
            release_line(9); busy_wait_us(5);
        }
        // Lower SCL before SDA so we never emit a spurious START while forming STOP.
        drive_low(9); busy_wait_us(5);
        drive_low(8); busy_wait_us(5);
        release_line(9); busy_wait_us(5);
        release_line(8); busy_wait_us(5);
        // Reset and configure I2C0 while pins are still high-Z GPIO inputs so we never glitch SDA/SCL.
        i2c_init(i2c0, 400000);
        gpio_set_function(8, GPIO_FUNC_I2C); gpio_set_function(9, GPIO_FUNC_I2C);
        gpio_pull_up(8); gpio_pull_up(9);
    }
    void recover_now() {
        recover_bus();
        needs_recovery = false;
    }
    bool read(uint8_t reg, uint8_t* data, unsigned count) {
        if (needs_recovery) return false;
        const uint32_t reg_timeout = count > 6 ? 120u : 100u;
        const uint32_t data_timeout = count > 6 ? count * 35u + 150u : count * 28u + 30u;
        const bool ok = i2c_write_timeout_us(i2c0, 0x76, &reg, 1, false, reg_timeout) == 1
            && i2c_read_timeout_us(i2c0, 0x76, data, count, false, data_timeout) == int(count);
        if (!ok) {
            if (runtime_mode) needs_recovery = true;
            else recover_now();
        }
        return ok;
    }
    bool write(uint8_t reg, uint8_t value) {
        if (needs_recovery) return false;
        uint8_t bytes[2]{reg, value};
        const bool ok = i2c_write_timeout_us(i2c0, 0x76, bytes, 2, false, 110u) == 2;
        if (!ok) {
            if (runtime_mode) needs_recovery = true;
            else recover_now();
        }
        return ok;
    }
    void wait_us(uint32_t us) { busy_wait_us(us); }
};
struct PicoSensors {
    Icm42688 imu; Bmp280 baro; UbxNavPvt gnss;
    PicoImuBus spi; PicoBaroBus i2c;
    SensorFrame pending[3]{};
    bool available[3]{};
    bool imu_bus_fault = false;
    bool imu_fault_deferred = false;
    uint64_t imu_fault_us = 0;
    bool baro_trigger_due = false;
    bool gnss_deferred_fault = false;
    bool gnss_deferred_overrun = false;
    uint8_t imu_missed = 0;
    uint32_t sequences[3]{}, cycles = 0, imu_samples = 0;
    unsigned next = 0;
    uint64_t boot;
    explicit PicoSensors(uint64_t token) : boot(token) {
        spi_init(spi0, 8000000); spi_set_format(spi0, 8, SPI_CPOL_0, SPI_CPHA_0, SPI_MSB_FIRST);
        gpio_set_function(2, GPIO_FUNC_SPI); gpio_set_function(3, GPIO_FUNC_SPI); gpio_set_function(4, GPIO_FUNC_SPI);
        gpio_init(5); gpio_put(5, true); gpio_set_dir(5, GPIO_OUT);
        i2c.recover_now();
        imu.begin(spi); baro.begin(i2c);
        // Initialize GNSS UART1 after >51 ms SPI/I2C startup waits and drain its RX FIFO so boot never starts overrun.
        uart_init(uart1, 115200); gpio_set_function(21, GPIO_FUNC_UART); gpio_pull_up(21);
        uart_set_hw_flow(uart1, false, false); uart_set_format(uart1, 8, 1, UART_PARITY_NONE); uart_set_fifo_enabled(uart1, true);
        {
            auto* hw = uart_get_hw(uart1);
            while (uart_is_readable(uart1)) (void)hw->dr;
            hw->rsr = 0;
        }
        i2c.runtime_mode = true;
    }
    void publish(unsigned index, SensorFrame& frame, uint64_t now, bool error = false, bool overrun = false) {
        if (sequences[index] == UINT32_MAX) { available[index] = false; return; }
        frame.kind = SensorKind(index + 1); frame.device = uint16_t(index + 1);
        frame.boot = boot; frame.sequence = ++sequences[index];
        if (error) { frame.flags = sensor_bus_error | sensor_estimated_time; frame.captured_us = now; }
        if (overrun) frame.flags |= sensor_overrun;
        frame.completed_us = time_us_64();
        if (available[index]) frame.flags |= sensor_overrun;
        pending[index] = frame; available[index] = true;
    }
    void poll(uint64_t now) {
        ++cycles;
        SensorFrame frame;
        frame.captured_us = now;
        bool imu_published_this_tick = false;
        const int result = imu.sample(spi, frame);
        if (result < 0) {
            if (!imu_bus_fault && !imu_fault_deferred) imu_fault_us = now;
            imu_bus_fault = true;
            imu_missed = 0;
        } else if (result > 0) {
            imu_missed = 0;
            imu_bus_fault = false;
            imu_fault_deferred = false;
            imu_fault_us = 0;
            if (++imu_samples % 20 == 0) {
                publish(0, frame, now);
                imu_published_this_tick = true;
            }
        } else if (imu.initialized) {
            // At 1 kHz ODR, >5 consecutive ticks without DATA_RDY indicates a stalled/disconnected low-MISO IMU.
            if (imu_missed < 255) ++imu_missed;
            if (imu_missed > 5) {
                if (!imu_bus_fault && !imu_fault_deferred) imu_fault_us = now;
                imu_bus_fault = true;
            }
        }
        if (imu_bus_fault && cycles % 20 == 0) {
            imu_bus_fault = false;
            imu_fault_deferred = true;
        }
        if (imu_fault_deferred && !imu_published_this_tick && !available[0]) {
            imu_fault_deferred = false;
            SensorFrame fault{};
            fault.length = 16;
            const uint64_t fault_at = (imu_fault_us && now >= imu_fault_us && now - imu_fault_us <= 45000) ? imu_fault_us : now;
            imu_fault_us = 0;
            publish(0, fault, fault_at, true);
        }
        if (cycles % 100 == 0) baro_trigger_due = true;
        if (i2c.needs_recovery) {
            i2c.recover_now();
        } else {
            if (baro_trigger_due) {
                baro_trigger_due = false;
                if (!baro.trigger(i2c, now)) { frame = SensorFrame{}; frame.length = 30; publish(1, frame, now, true); }
            }
            frame = SensorFrame{};
            const int pressure = baro.sample(i2c, now, frame);
            if (pressure > 0) publish(1, frame, now);
            else if (pressure < 0 && baro.initialized) { frame.length = 30; publish(1, frame, now, true); }
        }
        bool gnss_uart_error = false, gnss_uart_overrun = false, gnss_published_this_tick = false;
        for (unsigned i = 0; i < 32 && uart_is_readable(uart1); ++i) {
            const uint32_t dr = uart_get_hw(uart1)->dr;
            if (dr & 0xf00u) {
                if (dr & 0x800u) gnss_uart_overrun = true;
                gnss_uart_error = true;
                gnss.used = 0;
                gnss.resynced = false;
                uart_get_hw(uart1)->rsr = 0;
                continue;
            }
            frame = SensorFrame{};
            if (gnss.feed(uint8_t(dr & 0xffu), now, frame)) {
                const bool had_error = gnss_uart_error || gnss_deferred_fault;
                const bool had_overrun = gnss_uart_overrun || gnss_deferred_overrun;
                if (had_error && !had_overrun) frame.flags |= sensor_timing_unvalidated;
                publish(2, frame, now, false, had_overrun);
                gnss_deferred_overrun = false;
                gnss_deferred_fault = false;
                gnss_uart_error = false;
                gnss_uart_overrun = false;
                gnss_published_this_tick = true;
            }
        }
        if (gnss_uart_error && (gnss_published_this_tick || available[2])) {
            if (gnss_uart_overrun && gnss_published_this_tick) pending[2].flags |= sensor_overrun;
            gnss_deferred_fault = true;
            gnss_deferred_overrun = gnss_deferred_overrun || gnss_uart_overrun;
        } else if ((gnss_uart_error || gnss_deferred_fault) && !gnss_published_this_tick && !available[2]) {
            frame = SensorFrame{}; frame.length = 80;
            publish(2, frame, now, true, gnss_uart_overrun || gnss_deferred_overrun);
            gnss_deferred_fault = false;
            gnss_deferred_overrun = false;
        }
    }
    bool has_pending() const { return available[0] || available[1] || available[2]; }
    void report(Wire& wire) {
        for (unsigned i = 0; i < 3; ++i) {
            unsigned index = (next + i) % 3;
            if (available[index] && wire.queue_sensor(pending[index])) { available[index] = false; next = (index + 1) % 3; break; }
        }
    }
};
static_assert(sizeof(PicoSensors) <= 768, "Sensor acquisition memory budget exceeded");
}
