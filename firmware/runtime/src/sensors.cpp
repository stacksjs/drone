#include "sensors.hpp"
namespace drone {
static void put(uint8_t* p, uint64_t v, unsigned n) { for (unsigned i = 0; i < n; ++i) p[i] = uint8_t(v >> (i * 8)); }
static uint64_t get(const uint8_t* p, unsigned n) { uint64_t v = 0; for (unsigned i = 0; i < n; ++i) v |= uint64_t(p[i]) << (i * 8); return v; }
static uint16_t expected_sensor_length(SensorKind kind) {
    return kind == SensorKind::imu ? 16 : kind == SensorKind::barometer ? 30 : 80;
}
void encode_sensor(const SensorFrame& f, uint8_t (&b)[sensor_frame_size]) {
    for (auto& v : b) v = 0;
    const uint16_t length = f.length <= 80 ? f.length : 0;
    b[0] = 'D'; b[1] = 'S'; b[2] = 1; b[3] = uint8_t(f.kind);
    put(b + 4, f.sequence, 4); put(b + 8, f.boot, 8); put(b + 16, f.captured_us, 8); put(b + 24, f.completed_us, 8);
    put(b + 32, f.flags, 4); put(b + 36, f.device, 2); put(b + 38, length, 2); put(b + 40, f.uncertainty_us, 4);
    if (length > 0) std::memcpy(b + 44, f.payload, length);
    put(b + 124, crc32(b, 124), 4);
}
bool decode_sensor(const uint8_t (&b)[sensor_frame_size], SensorFrame& f) {
    if (b[0] != 'D' || b[1] != 'S' || b[2] != 1 || b[3] < 1 || b[3] > 3 || get(b + 124, 4) != crc32(b, 124)) return false;
    const auto kind = SensorKind(b[3]);
    const uint32_t sequence = uint32_t(get(b + 4, 4));
    const uint64_t boot = get(b + 8, 8);
    const uint64_t captured_us = get(b + 16, 8);
    const uint64_t completed_us = get(b + 24, 8);
    const uint32_t flags = uint32_t(get(b + 32, 4));
    const uint16_t device = uint16_t(get(b + 36, 2));
    const uint16_t length = uint16_t(get(b + 38, 2));
    const uint32_t uncertainty_us = uint32_t(get(b + 40, 4));
    if (sequence == 0 || boot == 0 || device != uint16_t(kind) || length != expected_sensor_length(kind)
        || completed_us < captured_us || (completed_us - captured_us) > 50000 || (flags & ~63u) != 0
        || (flags & (sensor_valid | sensor_bus_error)) == 0
        || ((flags & sensor_valid) && (flags & sensor_bus_error))) return false;
    for (unsigned i = length; i < 80; ++i) if (b[44 + i] != 0) return false;
    f.kind = kind; f.sequence = sequence; f.boot = boot;
    f.captured_us = captured_us; f.completed_us = completed_us; f.flags = flags;
    f.device = device; f.length = length; f.uncertainty_us = uncertainty_us;
    std::memcpy(f.payload, b + 44, 80); return true;
}
static bool valid_ubx_nav_pvt_header(const uint8_t* p) {
    return p[0] == 0xb5 && p[1] == 0x62 && p[2] == 1 && p[3] == 7 && p[4] == 92 && p[5] == 0;
}
static unsigned resync_ubx(uint8_t (&bytes)[100], unsigned count) {
    for (unsigned pos = 1; pos < count; ++pos) {
        if (bytes[pos] == 0xb5 && (pos + 1 == count || bytes[pos + 1] == 0x62)) {
            const unsigned remain = count - pos;
            if (remain >= 6 && !valid_ubx_nav_pvt_header(bytes + pos)) continue;
            std::memmove(bytes, bytes + pos, remain);
            return remain;
        }
    }
    return 0;
}
bool UbxNavPvt::feed(uint8_t byte, uint64_t now, SensorFrame& f) {
    if (used > 0 && (now < first_us || now - first_us > 48000)) { used = 0; resynced = false; }
    if ((used == 0 && byte != 0xb5) || (used == 1 && byte != 0x62)) {
        used = byte == 0xb5 ? 1 : 0; resynced = false; if (used) { bytes[0] = byte; first_us = now; } return false;
    }
    if (used == 0) { first_us = now; resynced = false; }
    bytes[used++] = byte;
    if (used == 6 && !valid_ubx_nav_pvt_header(bytes)) {
        used = resync_ubx(bytes, 6);
        resynced = used > 1;
        if (used) first_us = now;
        return false;
    }
    if (used != 100) return false;
    uint8_t a = 0, b = 0;
    for (unsigned i = 2; i < 98; ++i) { a = uint8_t(a + bytes[i]); b = uint8_t(b + a); }
    if (!valid_ubx_nav_pvt_header(bytes) || a != bytes[98] || b != bytes[99]) {
        used = resync_ubx(bytes, 100);
        resynced = used > 1;
        if (used) first_us = now;
        return false;
    }
    const bool from_resync = resynced;
    used = 0;
    resynced = false;
    if (now < first_us || now - first_us > 48000) return false;
    uint32_t tow = uint32_t(get(bytes + 6, 4));
    constexpr uint32_t week_ms = 604800000u, half_week_ms = week_ms / 2u;
    const bool valid_time = (bytes[17] & 0x03u) == 0x03u;
    if (tow >= week_ms) return false;
    const bool unvalidated_after_lock = tow_validated && !valid_time;
    const bool lock_transition = seen && !tow_validated && valid_time;
    if (seen && !lock_transition && !unvalidated_after_lock && tow == last_tow) return false;
    const uint32_t forward = seen ? (tow + week_ms - last_tow) % week_ms : 0;
    const bool reversed = seen && !lock_transition && !unvalidated_after_lock && forward > half_week_ms;
    if (!reversed && !unvalidated_after_lock) {
        seen = true;
        last_tow = tow;
        if (valid_time) tow_validated = true;
    }
    f.kind = SensorKind::gnss; f.device = 3; f.length = 80;
    f.captured_us = first_us;
    f.flags = sensor_valid | sensor_estimated_time
        | ((reversed || unvalidated_after_lock) ? sensor_source_time_error : 0)
        | (from_resync ? sensor_timing_unvalidated : 0);
    f.uncertainty_us = UINT32_MAX; // Receipt time only; no PPS measurement-time alignment yet.
    std::memcpy(f.payload, bytes + 6, 80);
    return true;
}
}
