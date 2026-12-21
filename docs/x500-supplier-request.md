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

- Confirm both Pixhawk IMUs by part number. We seek ICM-42688-P and
  BMI088. Include the board revision, firmware target and version, and
  any available disarmed diagnostic showing both IMUs healthy. Omit
  serial numbers, coordinates and personal data.
  For PX4, if an existing disarmed bench log is available, could you
  provide just the unedited `sensors_status_imu` CSV from `ulog2csv`?
  Please confirm it represents the proposed revision and identify the
  firmware build separately. Please keep the original log private.
- Confirm the M10 GPS part number, connector, safety switch and buzzer.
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
