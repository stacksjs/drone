#pragma once
#include <cstdint>
namespace drone {
// The same limits as resources/functions/drone/estimation/imu-delta.ts, in integer microseconds.
constexpr uint32_t delta_max_increments = 64, delta_max_increment_us = 10000, delta_max_interval_us = 50000;
constexpr float delta_max_angle_rad = 0.35f, delta_max_velocity_mps = 10.0f;
enum class DeltaResult : uint8_t { accepted, invalid_increment, time_reversal, increment_gap, interval_full };
/** Rotation vector from start to end body frame, and velocity change resolved in the start body frame. */
struct ImuDelta {
    uint64_t from_us = 0, at_us = 0;
    float angle_rad[3]{}, velocity_mps[3]{};
    float coning_rad = 0, rotation_mps = 0;
    uint32_t increments = 0;
};
/**
 * Coning and sculling corrected accumulation of integrated IMU increments. Every call does a fixed
 * amount of single-precision work with no allocation, loop over history or division by a measurement.
 * A refused increment changes nothing. After a gap the missing motion is unknown, so call restart.
 */
class ImuDeltaAccumulator {
public:
    explicit ImuDeltaAccumulator(uint64_t start_us) : from_us_(start_us), last_us_(start_us) {}
    DeltaResult add(uint64_t at_us, const float (&angle_rad)[3], const float (&velocity_mps)[3]);
    bool take(ImuDelta& delta);
    bool restart(uint64_t at_us);
    uint32_t pending() const { return count_; }
private:
    uint64_t from_us_, last_us_;
    uint32_t count_ = 0, previous_dt_us_ = 0;
    float alpha_[3]{}, beta_[3]{}, nu_[3]{}, scul_[3]{}, previous_angle_[3]{}, previous_velocity_[3]{};
    void clear();
};
/**
 * Synthetic 1 kHz increments through the accumulator, taken every tenth scheduler tick. It exists so a
 * board can time this work inside the recorded tick deadline. It reads no sensor and drives no output.
 */
class DeltaBench {
public:
    explicit DeltaBench(uint64_t start_us) : accumulator_(start_us) {}
    bool poll(uint64_t now_us);
    const ImuDelta& latest() const { return latest_; }
    uint32_t taken() const { return taken_; }
private:
    ImuDeltaAccumulator accumulator_;
    ImuDelta latest_;
    uint32_t ticks_ = 0, taken_ = 0;
};
static_assert(sizeof(ImuDeltaAccumulator) <= 96, "IMU delta state budget exceeded");
static_assert(sizeof(DeltaBench) <= 176, "IMU delta bench budget exceeded");
}
