# Quote request for one Holybro X500 v2 evaluation aircraft

We are evaluating an aircraft for farm mapping with a fixed Raspberry Pi 5
and camera. Please quote one development kit with a full-size Pixhawk 6C
and M10 GPS. If unavailable, please quote the 30125 ARF with equivalent
separate components. We will select the radio variant after confirming
regional requirements. Please keep 433 MHz and 915 MHz offers separate.

Please identify the stock lot, lead time, currency, unit prices, quote expiry,
freight and taxes where known. Show any quantity discounts separately.
List excluded components and return terms for mismatched revisions.
Please flag unknowns and proposed substitutions before quoting equivalents.
This is a request for information only.

## What would ship?

- Please confirm the kit SKU and whether the controller is a full-size
  6C or a 6X. If a listing mentions both a 6C and three ICM-45686
  sensors, please resolve that discrepancy and identify the included
  power module before quoting.
- Confirm both Pixhawk IMUs by part number. We seek ICM-42688-P and
  BMI088. Include the board revision, firmware target and version, and
  any available disarmed diagnostic showing both IMUs healthy. Omit
  serial numbers, coordinates and personal data.
  For PX4, if an existing disarmed bench log is available, could you
  provide just the unedited `sensors_status_imu` CSV from `ulog2csv`?
  Please confirm it represents the proposed revision and identify the
  firmware build separately. Please keep the original log private.
- Confirm the M10 GPS part number, connector, safety switch and buzzer.
  We seek 12040 with IST8310 on GPS1. Quote 12093 with IST8308 separately.
  If an existing disarmed PX4 bench log is available, please include
  the unedited `sensor_mag` CSV for each logged instance and identify
  the external compass and orientation. Keep the full log private.
  Identify the telemetry pair and any separate receiver included.
- List motor, ESC, propeller, power module and distribution board part
  numbers and revisions. Please include photos of both mating ends at
  the battery, module, distribution board, ESC input and motor connections.
  Can you explain the XT30 and MR30 motor descriptions across listings?
- Confirm plate revision, hole spacing, available height and clearance for
  a cooled Pi 5, camera cable and separate protected supply. Please quote
  any required mounting hardware separately.

## Which limits apply to this lot?

1. Does the supplied 1045 propeller match the T1045II in the
   [factory chart](https://cdn.shopify.com/s/files/1/0604/5905/7341/files/X500MotorSpec.png?v=1678791632)?
   Is spare 530084 the same revision? The chart gives a 1.2 kg thrust
   limitation and shows 1,289 g and 1,332 g in its last two rows. Please
   explain that difference and provide the applicable thrust, speed,
   duration, temperature and inspection limits for the shipped propeller.
2. Please supply the installed harness specifications, including wire gauge,
   continuous and transient current ratings, permitted durations, cooling
   conditions and thermal limits for each section. How does the assembly
   account for the [supplied module leads](https://docs.holybro.com/power-module-and-pdb/power-module/connector-and-wire-rating)
   rated at 30 A continuous and 60 A for less than a minute?
3. If available, please attach existing manufacturer measurements for
   the exact build with the 4S battery identified. Include battery mass,
   takeoff mass, fixed payload, accessory consumption, current over time,
   temperatures, mission duration, landing reserve and test conditions.
   Please distinguish measured results from estimates. We do not request
   new powered tests or any operation beyond published limits.
4. If existing PX4 records are available, please include just the
   `battery_status` CSV for the monitored branch. Omit serial numbers
   and location data. Identify the branch, sample interval, calibration
   reference and any loads outside the sensor path. Please retain
   missing readings and the original timestamp spacing. Keep battery
   temperature and discharged mAh where recorded. Identify any current
   override during logging and distinguish battery temperature from
   separate connector, lead and ESC measurements.

## Optional S500 comparison

Please quote an S500 V2 alternative separately. Use ARF 30062 with the
2216 KV920 motors and 20 A ESCs, an aluminum full-size Pixhawk 6C with
PM02 V3 (11055 + 15010), M10 12040 and one regional 100 mW SiK pair.
Keep the radio frequency and controller revision identical on both quotes.
Please exclude the bare 510074 frame from the propulsion price.

Can you provide a dimensioned mounting drawing or photographs showing
the plate revision, fastener spacing, landing gear clearance and access
for the cooled Pi 5, camera ribbon and protected supply? Please itemize
adapter hardware and assembly time. Identify the actual propellers and
document the complete current path including the PM02 leads. Please use
existing S500 measurements for the quoted load and battery if available.
Leave unknowns open rather than substituting X500 test results.
