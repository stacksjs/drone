#include "imu_delta.hpp"
#include "runtime.hpp"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#define CHECK(x) do { if (!(x)) { std::fprintf(stderr, "line %d: %s\n", __LINE__, #x); return 1; } } while (0)
using drone::DeltaResult;
namespace {
template<class T> void put(uint8_t*& at, const T& value) { std::memcpy(at, &value, sizeof(T)); at += sizeof(T); }
/** Little-endian [u64 at, f32 angle x3, f32 velocity x3] increments in, one 60-byte delta out per `every`. */
int replay(unsigned every) {
    drone::ImuDeltaAccumulator accumulator(0);
    uint8_t input[32];
    std::size_t read = 0;
    while ((read = std::fread(input, 1, sizeof(input), stdin)) == sizeof(input)) {
        uint64_t at; float angle[3], velocity[3];
        std::memcpy(&at, input, 8); std::memcpy(angle, input + 8, 12); std::memcpy(velocity, input + 20, 12);
        if (accumulator.add(at, angle, velocity) != DeltaResult::accepted) return 3;
        if (accumulator.pending() < every) continue;
        drone::ImuDelta delta;
        if (!accumulator.take(delta)) return 4;
        uint8_t output[60], *next = output;
        put(next, delta.from_us); put(next, delta.at_us); put(next, delta.angle_rad); put(next, delta.velocity_mps);
        put(next, delta.coning_rad); put(next, delta.rotation_mps); put(next, delta.increments); put(next, accumulator.pending()); put(next, uint32_t(sizeof(accumulator)));
        if (std::fwrite(output, 1, sizeof(output), stdout) != sizeof(output)) return 1;
    }
    if (read != 0) return 2;
    return std::ferror(stdin) ? 1 : 0;
}
}
int main(int argc, char** argv) {
    if (argc == 3 && std::strcmp(argv[1], "--replay") == 0) {
        char* end = nullptr;
        const long every = std::strtol(argv[2], &end, 10);
        if (!argv[2][0] || (end && *end) || every < 1 || every > int(drone::delta_max_increments)) return 2;
        return replay(unsigned(every));
    }
    const float angle[3] = {0.001f, 0, 0}, velocity[3] = {0, 0, -0.01f}, still[3] = {0, 0, 0};
    drone::ImuDelta delta;
    drone::ImuDeltaAccumulator accumulator(1000);
    CHECK(!accumulator.take(delta));
    const float bad_values[] = {std::numeric_limits<float>::quiet_NaN(), std::numeric_limits<float>::infinity(), 0.36f, -0.36f};
    for (float value : bad_values) {
        const float bad[3] = {0, value, 0};
        CHECK(accumulator.add(2000, bad, velocity) == DeltaResult::invalid_increment);
    }
    const float fast[3] = {0, 0, 10.1f};
    CHECK(accumulator.add(2000, angle, fast) == DeltaResult::invalid_increment);
    CHECK(accumulator.add(1000, angle, velocity) == DeltaResult::time_reversal);
    CHECK(accumulator.add(11001, angle, velocity) == DeltaResult::increment_gap);
    CHECK(accumulator.pending() == 0);
    for (unsigned k = 1; k <= 50; ++k) CHECK(accumulator.add(1000 + k * 1000, angle, velocity) == DeltaResult::accepted);
    CHECK(accumulator.add(52000, angle, velocity) == DeltaResult::interval_full);
    CHECK(accumulator.pending() == 50 && accumulator.take(delta));
    CHECK(delta.from_us == 1000 && delta.at_us == 51000 && delta.increments == 50);
    CHECK(std::fabs(delta.angle_rad[0] - 0.05f) < 1e-7f && delta.coning_rad == 0);
    // Constant roll under constant body force: v = [0, (1 - cos phi) f/w, -sin(phi) f/w] with f/w = 10.
    CHECK(std::fabs(delta.velocity_mps[1] - 10 * (1 - std::cos(0.05f))) < 1e-5f);
    CHECK(std::fabs(delta.velocity_mps[2] + 10 * std::sin(0.05f)) < 1e-5f);
    // A refused or restarted interval never reaches the next delta, and time cannot run back.
    CHECK(accumulator.add(52000, angle, velocity) == DeltaResult::accepted);
    CHECK(!accumulator.restart(51999) && accumulator.pending() == 1);
    CHECK(accumulator.restart(80000) && accumulator.pending() == 0 && !accumulator.take(delta));
    CHECK(accumulator.add(81000, still, velocity) == DeltaResult::accepted && accumulator.take(delta));
    CHECK(delta.from_us == 80000 && delta.angle_rad[0] == 0 && delta.rotation_mps == 0);
    drone::ImuDeltaAccumulator brief(0);
    for (unsigned k = 1; k <= drone::delta_max_increments; ++k) CHECK(brief.add(k * 500, angle, velocity) == DeltaResult::accepted);
    CHECK(brief.add(65 * 500, angle, velocity) == DeltaResult::interval_full);
    // The bench runs beside the real scheduler, and a missed tick stops it instead of bridging a gap.
    drone::Runtime runtime(1);
    drone::DeltaBench bench(0);
    for (uint64_t k = 1; k <= 1000; ++k) CHECK(runtime.tick(k * drone::period_us, k * drone::period_us) && bench.poll(k * drone::period_us));
    CHECK(bench.taken() == 100 && bench.latest().increments == 10 && bench.latest().at_us == 1000000);
    CHECK(bench.latest().coning_rad > 0 && bench.latest().rotation_mps > 0);
    CHECK(!bench.poll(1000 * drone::period_us + drone::delta_max_increment_us + 1));
    std::puts("IMU delta accumulation, limits, restart and scheduled bench passed");
    return 0;
}
