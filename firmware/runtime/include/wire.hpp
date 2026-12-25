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
    bool response = false, periodic_pending = false;
    void resync_rx(uint64_t now) {
        if (now < rx_start_us || now - rx_start_us > 20000) {
            received = 0;
            return;
        }
        for (unsigned pos = 1; pos < received; ++pos) {
            if (rx[pos] == 'D' && (pos + 1 == received || rx[pos + 1] == 'R')) {
                const unsigned remain = received - pos;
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
        // 32 bytes per tick bounds work even under a continuous sender.
        for (unsigned i = 0; i < 32 && io.readable(); ++i) {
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
        for (unsigned i = 0; i < 32 && sent < tx_size && io.writable(); ++i)
            io.write(tx[sent++]);
    }
    void report(drone::Runtime& runtime, uint64_t now, bool periodic) {
        if (periodic) periodic_pending = true;
        if (sent != tx_size || (!response && !periodic_pending)) return;
        uint8_t bytes[drone::frame_size];
        drone::encode(runtime.status(now), bytes);
        std::memcpy(tx, bytes, drone::frame_size); tx_size = drone::frame_size; sent = 0;
        response = false; periodic_pending = false;
    }
    bool queue_sensor(const SensorFrame& frame) {
        if (sent != tx_size || response) return false;
        encode_sensor(frame, tx); tx_size = sensor_frame_size; sent = 0; return true;
    }
};
static_assert(sizeof(Wire) <= 224, "UART memory budget exceeded");
}
