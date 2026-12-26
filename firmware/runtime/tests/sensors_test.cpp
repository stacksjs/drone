#include "sensors.hpp"
#include <cstdio>
#include <cstring>
#define CHECK(x) do { if (!(x)) { std::fprintf(stderr, "line %d: %s\n", __LINE__, #x); return 1; } } while (0)
struct RegisterBus {
    uint8_t registers[256]{};
    bool fails = false;
    unsigned waited = 0, reads = 0;
    bool read(uint8_t reg, uint8_t* data, unsigned count) { ++reads; if (fails) return false; std::memcpy(data, registers + reg, count); return true; }
    bool write(uint8_t reg, uint8_t value) { if (fails) return false; registers[reg] = value; return true; }
    void wait_us(uint32_t time) { waited += time; }
};
int main(int argc, char** argv) {
    if (argc == 2 && std::strcmp(argv[1], "--roundtrip") == 0) {
        uint8_t input[drone::sensor_frame_size], output[drone::sensor_frame_size];
        while (true) {
            auto size = std::fread(input, 1, sizeof(input), stdin);
            if (size == 0) return std::ferror(stdin) ? 1 : 0;
            drone::SensorFrame frame;
            if (size != sizeof(input) || !drone::decode_sensor(input, frame)) return 2;
            drone::encode_sensor(frame, output);
            if (std::fwrite(output, 1, sizeof(output), stdout) != sizeof(output)) return 1;
        }
    }
    drone::SensorFrame frame;
    RegisterBus bus; bus.registers[0x75] = 0x47;
    drone::Icm42688 imu;
    CHECK(imu.begin(bus)); CHECK(bus.waited >= 45000);
    CHECK(bus.registers[0x4e] == 0x0f && bus.registers[0x4f] == 6 && bus.registers[0x50] == 6);
    CHECK(imu.sample(bus, frame) == 0);
    bus.registers[0x2d] = 0xff; // Floating-high MISO must be flagged as bus error, not valid data.
    CHECK(imu.sample(bus, frame) == -1);
    bus.registers[0x2d] = 0x88; // Reserved bit 7 set must also fail.
    CHECK(imu.sample(bus, frame) == -1);
    bus.registers[0x2d] = 8; bus.registers[0x23] = 0xf8; // z = -2048 counts, sensor-axis specific force.
    CHECK(imu.sample(bus, frame) == 1 && frame.length == 16 && frame.device == 1);
    frame.boot = 1; frame.sequence = 1; frame.captured_us = 1000; frame.completed_us = 1010;
    uint8_t bytes[drone::sensor_frame_size]; drone::encode_sensor(frame, bytes);
    drone::SensorFrame copy; CHECK(drone::decode_sensor(bytes, copy)); CHECK(copy.payload[6] == 0xf8);
    bytes[80] ^= 1; CHECK(!drone::decode_sensor(bytes, copy));
    // Duration > 50 ms and missing valid/bus_error flags must be rejected.
    drone::SensorFrame bad_frame = frame; bad_frame.completed_us = 60000;
    drone::encode_sensor(bad_frame, bytes); CHECK(!drone::decode_sensor(bytes, copy));
    bad_frame = frame; bad_frame.flags = drone::sensor_estimated_time;
    drone::encode_sensor(bad_frame, bytes); CHECK(!drone::decode_sensor(bytes, copy));
    bus.fails = true; CHECK(imu.sample(bus, frame) == -1);
    CHECK(!imu.begin(bus) && !imu.initialized); // Failed re-init must clear initialized flag.
    RegisterBus bad; drone::Icm42688 absent; CHECK(!absent.begin(bad));
    RegisterBus pressure; pressure.registers[0xd0] = 0x58; pressure.registers[0x8e] = 1;
    drone::Bmp280 baro;
    CHECK(!baro.begin(pressure)); // Reject zero dig_T1.
    pressure.registers[0x88] = 0xff; pressure.registers[0x89] = 0xff;
    CHECK(!baro.begin(pressure)); // Reject 0xffff dig_T1.
    pressure.registers[0x88] = 1; pressure.registers[0x89] = 0;
    CHECK(baro.begin(pressure)); CHECK(baro.trigger(pressure, 1000));
    CHECK(baro.sample(pressure, 10000, frame) == 0);
    pressure.registers[0xf3] = 8; CHECK(baro.sample(pressure, 11000, frame) == 0);
    // Split status poll and 6-byte readout across two ticks (at most 1 bus read per tick).
    pressure.registers[0xf3] = 0x04; // Reserved bit 2 set must fail immediately.
    CHECK(baro.sample(pressure, 11500, frame) == -1);
    CHECK(baro.trigger(pressure, 11600));
    pressure.registers[0xf3] = 0;
    pressure.reads = 0;
    CHECK(baro.sample(pressure, 22000, frame) == 0 && pressure.reads == 1);
    pressure.reads = 0;
    CHECK(baro.sample(pressure, 23000, frame) == 1 && pressure.reads == 1);
    CHECK(frame.length == 30 && frame.captured_us == 11600 && frame.uncertainty_us == 11400);
    CHECK(baro.sample(pressure, 24000, frame) == 0); // No duplicate conversion.
    CHECK(baro.trigger(pressure, 30000)); pressure.registers[0xf3] = 8;
    CHECK(baro.sample(pressure, 51000, frame) == -1);
    pressure.registers[0xf3] = 0; CHECK(baro.trigger(pressure, 60000));
    CHECK(baro.sample(pressure, 70000, frame) == 0);
    CHECK(baro.sample(pressure, 71000, frame) == 1); // Conversion timeout is recoverable.
    pressure.fails = true; CHECK(!baro.begin(pressure) && !baro.initialized);
    uint8_t ubx[100]{}; ubx[0] = 0xb5; ubx[1] = 0x62; ubx[2] = 1; ubx[3] = 7; ubx[4] = 92;
    ubx[6] = 0xe8; ubx[7] = 3; ubx[26] = 3; ubx[27] = 1;
    auto checksum = [&]() { uint8_t a = 0, b = 0; for (unsigned i = 2; i < 98; ++i) { a = uint8_t(a + ubx[i]); b = uint8_t(b + a); } ubx[98] = a; ubx[99] = b; };
    checksum(); drone::UbxNavPvt parser;
    for (unsigned i = 0; i < 100; ++i) CHECK(parser.feed(ubx[i], 1000 + i, frame) == (i == 99));
    CHECK(frame.length == 80 && frame.captured_us == 1000 && frame.uncertainty_us == UINT32_MAX);
    for (auto byte : ubx) CHECK(!parser.feed(byte, 2000, frame)); // Same iTOW cannot refresh age.
    ubx[6]++; checksum(); ubx[99] ^= 1;
    for (auto byte : ubx) CHECK(!parser.feed(byte, 3000, frame));
    ubx[99] ^= 1;
    for (unsigned i = 0; i < 100; ++i) CHECK(parser.feed(ubx[i], 4000 + i, frame) == (i == 99));
    ubx[6]--; checksum();
    for (unsigned i = 0; i < 100; ++i) CHECK(parser.feed(ubx[i], 5000 + i, frame) == (i == 99));
    CHECK(frame.flags & drone::sensor_source_time_error);
    // Reversed packet must not regress last_tow (a replay of the original tow still fails).
    ubx[6]++; checksum();
    for (unsigned i = 0; i < 100; ++i) CHECK(!parser.feed(ubx[i], 5500 + i, frame));
    // Week rollover short gap and >60 s outage across Sunday 00:00 must advance cleanly without wedging.
    auto set_tow = [&](uint32_t value) {
        for (unsigned i = 0; i < 4; ++i) ubx[6 + i] = uint8_t(value >> (8 * i));
        checksum();
    };
    {
        drone::UbxNavPvt rollover;
        set_tow(604799000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(rollover.feed(ubx[i], 6000 + i, frame) == (i == 99));
        CHECK(!(frame.flags & drone::sensor_source_time_error));
        set_tow(5000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(rollover.feed(ubx[i], 7000 + i, frame) == (i == 99));
        CHECK(!(frame.flags & drone::sensor_source_time_error));
        // Backward jump across week boundary must flag sensor_source_time_error and preserve last_tow.
        set_tow(604799000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(rollover.feed(ubx[i], 8000 + i, frame) == (i == 99));
        CHECK(frame.flags & drone::sensor_source_time_error);
        set_tow(5000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(!rollover.feed(ubx[i], 9000 + i, frame)); // last_tow stayed 5000.
    }
    {
        drone::UbxNavPvt outage_rollover;
        set_tow(604790000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(outage_rollover.feed(ubx[i], 1000 + i, frame) == (i == 99));
        set_tow(51000u); // 61 s forward across Sunday 00:00 rollover.
        for (unsigned i = 0; i < 100; ++i) CHECK(outage_rollover.feed(ubx[i], 2000 + i, frame) == (i == 99));
        CHECK(!(frame.flags & drone::sensor_source_time_error));
    }
    {
        // Resync after checksum failure must reject embedded non-NAV-PVT UBX messages even when remain >= 6.
        drone::UbxNavPvt resync_check;
        uint8_t fake[100]{};
        fake[0] = 0xb5; fake[1] = 0x62; fake[2] = 1; fake[3] = 9; fake[4] = 92; fake[5] = 0; // class 1, id 9 (not NAV-PVT)
        fake[6] = 0x10; fake[7] = 0x27;
        uint8_t a = 0, b = 0;
        for (unsigned i = 2; i < 98; ++i) { a = uint8_t(a + fake[i]); b = uint8_t(b + a); }
        fake[98] = a; fake[99] = b;
        uint8_t bad_prefix[100]{};
        bad_prefix[0] = 0xb5; bad_prefix[1] = 0x62; bad_prefix[2] = 1; bad_prefix[3] = 7; bad_prefix[4] = 92; bad_prefix[5] = 0;
        std::memcpy(bad_prefix + 50, fake, 50); // Embedded non-NAV-PVT header at offset 50 (remain = 50 >= 6).
        for (unsigned i = 0; i < 100; ++i) CHECK(!resync_check.feed(bad_prefix[i], 1000 + i, frame));
        for (unsigned i = 50; i < 100; ++i) CHECK(!resync_check.feed(fake[i], 1100 + i, frame));
        // Valid embedded NAV-PVT after bad checksum resyncs cleanly and flags timing_unvalidated.
        set_tow(12345u);
        std::memcpy(bad_prefix + 50, ubx, 50);
        for (unsigned i = 0; i < 100; ++i) CHECK(!resync_check.feed(bad_prefix[i], 2000 + i, frame));
        bool emitted = false;
        for (unsigned i = 50; i < 100; ++i) emitted = resync_check.feed(ubx[i], 2100 + i, frame);
        CHECK(emitted && (frame.flags & drone::sensor_timing_unvalidated));
    }
    {
        // Cold boot: pre-lock receiver uptime iTOW (valid=0) transitioning to locked GPS week time
        // in the second half of the week must succeed once, and later reversals must still be flagged.
        drone::UbxNavPvt cold_boot;
        ubx[17] = 0x00; // Neither validDate nor validTime set.
        set_tow(1000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(cold_boot.feed(ubx[i], 1000 + i, frame) == (i == 99));
        CHECK(!(frame.flags & drone::sensor_source_time_error));
        ubx[17] = 0x03; // validDate | validTime locked in second half of GPS week.
        set_tow(450000000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(cold_boot.feed(ubx[i], 2000 + i, frame) == (i == 99));
        CHECK(!(frame.flags & drone::sensor_source_time_error));
        // Subsequent backward jump after GPS time lock must still set sensor_source_time_error.
        set_tow(449999000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(cold_boot.feed(ubx[i], 3000 + i, frame) == (i == 99));
        CHECK(frame.flags & drone::sensor_source_time_error);
        // Dropping valid bits cannot re-trigger a free jump or poison last_tow once validated.
        ubx[17] = 0x00;
        set_tow(449998000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(cold_boot.feed(ubx[i], 4000 + i, frame) == (i == 99));
        CHECK(frame.flags & drone::sensor_source_time_error);
        // Unvalidated forward iTOW after lock must be flagged without advancing last_tow.
        set_tow(460000000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(cold_boot.feed(ubx[i], 5000 + i, frame) == (i == 99));
        CHECK(frame.flags & drone::sensor_source_time_error);
        // Real GPS re-lock at 450001000 must succeed without a false reversal fault.
        ubx[17] = 0x03;
        set_tow(450001000u);
        for (unsigned i = 0; i < 100; ++i) CHECK(cold_boot.feed(ubx[i], 6000 + i, frame) == (i == 99));
        CHECK(!(frame.flags & drone::sensor_source_time_error));
        ubx[17] = 0x00;
    }
    std::puts("Sensor register drivers, bounds, conversion lifecycle and UBX parsing passed");
    return 0;
}
