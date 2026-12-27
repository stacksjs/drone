#include "imu_delta.hpp"
#include <cmath>
namespace drone {
namespace {
bool bounded(const float (&v)[3], float limit) {
    // A comparison with NaN is false, so NaN and infinity both fail.
    return std::fabs(v[0]) <= limit && std::fabs(v[1]) <= limit && std::fabs(v[2]) <= limit;
}
void add_cross(float (&sum)[3], const float (&a)[3], const float (&b)[3], float scale) {
    sum[0] += scale * (a[1] * b[2] - a[2] * b[1]);
    sum[1] += scale * (a[2] * b[0] - a[0] * b[2]);
    sum[2] += scale * (a[0] * b[1] - a[1] * b[0]);
}
float length(const float (&v)[3]) { return std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); }
}
void ImuDeltaAccumulator::clear() {
    count_ = 0;
    for (unsigned i = 0; i < 3; ++i) alpha_[i] = beta_[i] = nu_[i] = scul_[i] = 0;
}
DeltaResult ImuDeltaAccumulator::add(uint64_t at_us, const float (&angle)[3], const float (&velocity)[3]) {
    if (!bounded(angle, delta_max_angle_rad) || !bounded(velocity, delta_max_velocity_mps)) return DeltaResult::invalid_increment;
    if (at_us <= last_us_) return DeltaResult::time_reversal;
    if (at_us - last_us_ > delta_max_increment_us) return DeltaResult::increment_gap;
    if (count_ >= delta_max_increments || at_us - from_us_ > delta_max_interval_us) return DeltaResult::interval_full;
    const uint32_t dt_us = uint32_t(at_us - last_us_);
    const float slope = previous_dt_us_ ? (float(dt_us) / float(previous_dt_us_)) / 6.0f : 0.0f;
    float a[3], n[3], middle[3], turned[3]{};
    for (unsigned i = 0; i < 3; ++i) {
        a[i] = alpha_[i] + previous_angle_[i] * slope;
        n[i] = nu_[i] + previous_velocity_[i] * slope;
        middle[i] = alpha_[i] + angle[i] / 2;
    }
    add_cross(beta_, a, angle, 0.5f);
    add_cross(scul_, a, velocity, 0.5f);
    add_cross(scul_, n, angle, 0.5f);
    // Second-order rotation of this increment's force at its midpoint.
    add_cross(turned, middle, velocity, 1);
    add_cross(scul_, middle, turned, 0.5f);
    for (unsigned i = 0; i < 3; ++i) {
        alpha_[i] += angle[i];
        nu_[i] += velocity[i];
        previous_angle_[i] = angle[i];
        previous_velocity_[i] = velocity[i];
    }
    previous_dt_us_ = dt_us;
    last_us_ = at_us;
    ++count_;
    return DeltaResult::accepted;
}
bool ImuDeltaAccumulator::take(ImuDelta& delta) {
    if (count_ == 0) return false;
    float rotation[3] = {scul_[0], scul_[1], scul_[2]};
    add_cross(rotation, alpha_, nu_, 0.5f);
    delta.from_us = from_us_;
    delta.at_us = last_us_;
    for (unsigned i = 0; i < 3; ++i) {
        delta.angle_rad[i] = alpha_[i] + beta_[i];
        delta.velocity_mps[i] = nu_[i] + rotation[i];
    }
    delta.coning_rad = length(beta_);
    delta.rotation_mps = length(rotation);
    delta.increments = count_;
    from_us_ = last_us_;
    clear();
    return true;
}
bool ImuDeltaAccumulator::restart(uint64_t at_us) {
    if (at_us < last_us_) return false;
    from_us_ = last_us_ = at_us;
    previous_dt_us_ = 0;
    clear();
    for (unsigned i = 0; i < 3; ++i) previous_angle_[i] = previous_velocity_[i] = 0;
    return true;
}
bool DeltaBench::poll(uint64_t now_us) {
    // Two triangle waves a quarter period apart make a cone, so every correction term is exercised.
    const auto wave = [](uint32_t phase) { phase %= 40; return float(phase < 20 ? int(phase) - 10 : 30 - int(phase)) / 10; };
    const float angle[3] = {wave(ticks_) * 1e-3f, wave(ticks_ + 10) * 1e-3f, 0};
    const float velocity[3] = {wave(ticks_ + 10) * 1e-3f, wave(ticks_) * 1e-3f, -9.80665e-3f};
    if (accumulator_.add(now_us, angle, velocity) != DeltaResult::accepted) return false;
    if (++ticks_ % 10 != 0) return true;
    if (!accumulator_.take(latest_)) return false;
    ++taken_;
    return true;
}
}
