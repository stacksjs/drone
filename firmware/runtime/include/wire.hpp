#pragma once
#include "runtime.hpp"
#include "sensors.hpp"
#include <cstring>

namespace drone {
// HAL boundary: IO supplies nonblocking readable/read/writable/write methods.
struct Wire {
    uint8_t rx[drone::frame_size]{}, tx[drone::sensor_frame_size]{};
    uint64_t rx_start_us = 0;
    unsigned received = 0, sent = 0, tx_size = 0;
    bool response = false, periodic_pending = false, yield_sensor = false;
    void resync_rx(uint64_t now) {
        if (now < rx_start_us || now - rx_start_us > 20000) {
            received = 0;
            return;
        }
        for (unsigned pos = 1; pos < received; ++pos) {
            if (rx[pos] == 'D' && (pos + 1 == received || rx[pos + 1] == 'R')) {
                const unsigned remain = received - pos;
                if (remain >= 3 && rx[pos + 2] != drone::protocol_version) continue;
                if (remain >= 4 && (rx[pos + 3] < 1 || rx[pos + 3] > 4)) continue;
                std::memmove(rx, rx + pos, remain);
                received = remain;
                rx_start_us = now;
                return;
            }
        }
        received = 0;
    }
    void on_rx_fault(drone::Runtime& runtime) {
        const bool had_session = runtime.active();
        runtime.invalidate();
        received = 0;
        if (had_session) response = true;
    }
    template<class IO>
    void poll(drone::Runtime& runtime, uint64_t now, IO& io) {
        if (received > 0 && (now < rx_start_us || now - rx_start_us > 20000)) {
            on_rx_fault(runtime);
        }
        // 64 bytes per tick keeps pace with 460800 baud (~46 B/ms) while bounding work to at most one 64-byte frame.
        constexpr unsigned max_rx_per_tick = 64;
        for (unsigned i = 0; i < max_rx_per_tick && io.readable(); ++i) {
            auto byte = io.read();
            if ((received == 0 && byte != 'D') || (received == 1 && byte != 'R')) {
                const bool had_session = runtime.active();
                runtime.invalidate(); received = byte == 'D' ? 1 : 0;
                if (received) { rx[0] = 'D'; rx_start_us = now; }
                if (had_session) response = true;
                continue;
            }
            if (received == 0) rx_start_us = now;
            rx[received++] = byte;
            if ((received == 3 && byte != drone::protocol_version) || (received == 4 && (byte < 1 || byte > 4))) {
                const bool had_session = runtime.active();
                runtime.invalidate();
                resync_rx(now);
                if (had_session) response = true;
                continue;
            }
            if (received == drone::frame_size) {
                drone::Frame frame;
                if (drone::decode(rx, frame)) {
                    runtime.receive(frame, now);
                    received = 0;
                    response = true;
                } else {
                    const bool had_session = runtime.active();
                    runtime.invalidate();
                    resync_rx(now);
                    if (had_session) response = true;
                }
            }
        }
        flush_tx(io);
    }
    template<class IO>
    void flush_tx(IO& io) {
        for (unsigned i = 0; i < 32 && sent < tx_size && io.writable(); ++i)
            io.write(tx[sent++]);
    }
    void report(drone::Runtime& runtime, uint64_t now, bool periodic, bool sensors_pending = false) {
        if (periodic) periodic_pending = true;
        if (sent != tx_size || (!response && !periodic_pending)) return;
        if (sensors_pending && yield_sensor && !runtime.faulted()) return;
        drone::encode_into(runtime.status(now), tx);
        tx_size = drone::frame_size; sent = 0;
        response = false; periodic_pending = false;
        if (sensors_pending) yield_sensor = true;
    }
    bool queue_sensor(const SensorFrame& frame) {
        if (sent != tx_size || (response && !yield_sensor)) return false;
        encode_sensor(frame, tx); tx_size = sensor_frame_size; sent = 0; yield_sensor = false; return true;
    }
};
static_assert(sizeof(Wire) <= 224, "UART memory budget exceeded");
}
