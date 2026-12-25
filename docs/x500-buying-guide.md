# Holybro X500 v2 + Raspberry Pi 5 Buying Guide (US & Germany / EU)

Use this guide to buy everything needed around an existing **Raspberry Pi 5 (8 GB)** in the **United States** or **Germany / EU**, including fallback distributors when Holybro Direct is out of stock, plus our **Holybro Partner / Reseller Outreach** template for Open Farming.

**Critical regional differences before ordering:**

- **United States:** Order **915 MHz** SiK telemetry radio (Holybro SKU `17013`), **FCC** 2.4 GHz ELRS radio/receiver, **120 V US** AC plugs for the Pi 27 W bench PSU and ISDT charger, and an **FAA-accepted Broadcast Remote ID** module.
- **Germany / EU:** Order **433 MHz** SiK telemetry radio (Holybro SKU `17012`; 915 MHz is not legal ISM in Germany/EU), **EU LBT** 2.4 GHz ELRS firmware, **230 V EU Schuko** AC plugs, plus **LBA e-ID**, fireproof ID plaque, and mandatory **Drohnen-Haftpflichtversicherung**.
- **Pixhawk 6C receiver choice:** Stock PX4 v1.18.0 for FMUv6C omits the CRSF driver. Order the **RadioMaster ER6** (outputs SBUS directly into Pixhawk 6C `RC IN` with the included lead) unless you use a Pixhawk 6X or custom CRSF firmware.
- **Battery warning:** Stock X500 v2 20 A ESCs support **4S LiPo packs only**. Never connect a 6S battery.

## 1. Aircraft Base: Holybro X500 v2 + Pixhawk 6C + M10 GPS + SiK Radio

Buy the complete Development Kit first when available. If Holybro Direct is sold out, use the US or Germany/EU dealers below, or assemble from the exact split SKUs.

### Option A: Complete X500 v2 Development Kit (Easiest)

| Region | Shops | Variant to select |
| --- | --- | --- |
| **US** | [Holybro Direct](https://holybro.com/products/px4-development-kit-x500-v2) · [NewBeeDrone (San Diego, CA)](https://newbeedrone.com/products/holybro-x500-v2-full-kit-pixhawk-6c915mhz-telemetry-radio) · [HobbyGOAT](https://hobbygoat.com/products/holybro-px4-development-kit-x500-v2) · [GetFPV](https://www.getfpv.com) | Pixhawk 6C + M10 GPS + **915 MHz** telemetry radio (SKU `30189`) |
| **Germany / EU** | [Premium-Modellbau (DE)](https://www.premium-modellbau.de/holybro-px4-development-kit-x500-v2-433mhz-m10-gps-pixhawk-6c-30188) · [MyBotShop (DE)](https://www.mybotshop.de) (search `Holybro X500 V2`) · [European Drone Shop (EU)](https://www.europeandroneshop.com) | Pixhawk 6C + M10 GPS + **433 MHz** telemetry radio (SKU `30188`) |

Before paying any dealer, confirm in writing (see [x500-supplier-request.md](x500-supplier-request.md)):
1. Full-size Pixhawk 6C with **ICM-42688-P + BMI088** IMUs (verify the actual shipped board revision).
2. **M10 Standard GPS SKU `12040`** (10-pin cable with safety switch and buzzer, not the switchless `12086`).
3. **PM02 V3** analog power module and matching motor/ESC connectors (XT30 / MR30).

### Option B: Split-Parts Fallback (When Boxed Kit Is Out of Stock)

| Part & Holybro SKU | US Fallback Shops | Germany / EU Fallback Shops |
| --- | --- | --- |
| **X500 v2 ARF Kit (`30125`)** (frame, 4x 2216 KV920 motors, 4x 20 A ESCs, PDB, 1045 props; do NOT buy bare frame `30120` by mistake) | [NewBeeDrone ARF](https://newbeedrone.com/products/holybro-x500-v2-kits?variant=41459695583315) · [Holybro](https://holybro.com/products/x500-v2-kits) · [GetFPV](https://www.getfpv.com) | [MyBotShop (DE)](https://www.mybotshop.de) · [Premium-Modellbau (DE)](https://www.premium-modellbau.de) |
| **Pixhawk 6C + PM02 V3** (Aluminum `11055+15010` or Plastic `11054` + `15010`) | [Holybro Aluminum + PM02](https://holybro.com/products/pixhawk-6c?variant=42420293533885) · [NewBeeDrone Plastic 6C](https://newbeedrone.com/products/holybro-pixhawk-6c-flight-controller?variant=52192452444528) + [PM02 V3](https://newbeedrone.com/products/holybro-pm02-v3-power-module-12s?variant=41966384939091) · [GetFPV](https://www.getfpv.com) | [MyBotShop (DE)](https://www.mybotshop.de) · [Premium-Modellbau (DE)](https://www.premium-modellbau.de) · [Reichelt (DE)](https://www.reichelt.de) |
| **M10 Standard GPS (`12040`, 10-pin with switch + buzzer)** | [Holybro M10 12040](https://holybro.com/products/m10-gps?variant=42991226192061) · [NewBeeDrone M10](https://newbeedrone.com/products/holybro-m10-gps?variant=41205699608659) · [GetFPV](https://www.getfpv.com) | [MyBotShop (DE)](https://www.mybotshop.de) · [Premium-Modellbau (DE)](https://www.premium-modellbau.de) · [FPV24 (DE)](https://www.fpv24.com) |
| **SiK Telemetry Radio V3 100 mW** (`17013` US 915 MHz / `17012` EU 433 MHz) | [Holybro SiK V3](https://holybro.com/products/sik-telemetry-radio-v3) · [NewBeeDrone SiK V3](https://newbeedrone.com/products/holybro-sik-telemetry-radio-v3) | [Premium-Modellbau (DE)](https://www.premium-modellbau.de) · [MyBotShop (DE)](https://www.mybotshop.de) |

## 2. Raspberry Pi 5 Companion Accessories & Pi AI Camera

*(Skip the Pi 5 board itself if you already own an 8 GB Pi 5; buy a 4 GB or 8 GB Pi 5 for a second aircraft in Germany.)*

| Part | US Shops | Germany / EU Shops | Notes |
| --- | --- | --- | --- |
| **Raspberry Pi AI Camera (IMX500, SC1174)** | [PiShop.us](https://www.pishop.us/product/raspberry-pi-ai-camera/) · [Raspberry Pi Official](https://www.raspberrypi.com/products/ai-camera/) | [BerryBase (DE)](https://www.berrybase.de) · [Welectron (DE)](https://www.welectron.com) · [Reichelt (DE)](https://www.reichelt.de) | Includes 200 mm Standard-to-Mini (15-to-22-pin) Pi 5 ribbon cable. |
| **Raspberry Pi 5 Active Cooler (SC1148)** | [PiShop.us](https://www.pishop.us) · [Raspberry Pi Official](https://www.raspberrypi.com/products/active-cooler/) | [BerryBase (DE)](https://www.berrybase.de) · [Welectron (DE)](https://www.welectron.com) · [Reichelt (DE)](https://www.reichelt.de) | Required to prevent thermal throttling during IMX500 inference. |
| **Official Pi 27 W USB-C PSU (5 V / 5 A)** | [PiShop.us](https://www.pishop.us) · [Raspberry Pi Official](https://www.raspberrypi.com/products/27w-power-supply/) (US plug) | [BerryBase (DE)](https://www.berrybase.de) · [Welectron (DE)](https://www.welectron.com) · [Reichelt (DE)](https://www.reichelt.de) (EU plug) | Bench reference supply for `x500:doctor` USB-C PD 5 V/5 A verification. |
| **64 GB A2 microSD Card** (SanDisk Extreme / Samsung PRO Plus) | PiShop.us · Amazon US · Best Buy | [BerryBase (DE)](https://www.berrybase.de) · [Reichelt (DE)](https://www.reichelt.de) · Amazon.de | Flash Raspberry Pi OS Lite 64-bit. |
| **Short USB-A to USB-C Data Cable** (15-30 cm) | Amazon US · DigiKey · Mouser | [BerryBase (DE)](https://www.berrybase.de) · [Reichelt (DE)](https://www.reichelt.de) | Must be a data cable (not charge-only). |

## 3. Airborne Pi 5 Power Supply (4S LiPo -> Regulated 5 V / 5 A)

Choose **one** dedicated 5 V / 5 A regulator branch off the 4S pack (never power the Pi 5 from Pixhawk TELEM ports):

| Candidate | US Shops | Germany / EU Shops | Integration Notes |
| --- | --- | --- | --- |
| **Pololu D24V50F5 (`#2851`, 5 V / 5 A)** *(repo baseline)* | [Pololu Direct](https://www.pololu.com/product/2851) | [Eckstein-Shop (DE)](https://eckstein-shop.de) · [EXP-Tech (DE)](https://www.exp-tech.de) · [Botland (DE/EU)](https://botland.de) · [TME (DE/EU)](https://www.tme.eu) | Wire to Pi 5 5 V/GND GPIO pins with fused 18-20 AWG cable. Add `usb_max_current_enable=1` in `/boot/firmware/config.txt`. Never connect bench USB-C supply simultaneously. |
| **52Pi EP-0225** or **Geekworm Pi5-5V5APD** *(USB-C PD alternative)* | [52Pi EP-0225](https://52pi.com/products/52pi-pd-power-extension-adapter-board-for-raspberry-pi-5) · [Geekworm Pi5-5V5APD](https://geekworm.com/products/rpi5-5v5a-pd) | Amazon.de · [BerryBase (DE)](https://www.berrybase.de) · direct EU shipping | Accepts 9-24 V DC and advertises 5 V / 5 A USB-C PD. Validate `EXT5V_V` under full load with `./buddy x500:doctor`. |

## 4. Independent RC Transmitter & Receiver

| Part | US Shops | Germany / EU Shops | Notes |
| --- | --- | --- | --- |
| **RadioMaster Pocket (ELRS 2.4 GHz, Mode 2)** | [RadioMaster Direct](https://radiomasterrc.com/products/pocket-radio-controller-m2) · [GetFPV](https://www.getfpv.com) · [ReadyMadeRC](https://www.readymaderc.com) | [FPV24 (DE)](https://www.fpv24.com) (select **ELRS EU LBT, Mode 2**) · [Rotorama (EU)](https://www.rotorama.de) | Buy **ELRS**, never CC2500. |
| **RadioMaster ER6 (2.4 GHz ELRS Receiver with SBUS lead)** | [RadioMaster Direct](https://radiomasterrc.com/products/er6-2-4ghz-elrs-pwm-receiver) · [GetFPV](https://www.getfpv.com) · [ReadyMadeRC](https://www.readymaderc.com) · [Motion RC](https://www.motionrc.com) | [FPV24 (DE)](https://www.fpv24.com) · [Rotorama (EU)](https://www.rotorama.de) · [Premium-Modellbau (DE)](https://www.premium-modellbau.de) | Plugs into Pixhawk 6C `RC IN` using SBUS output. |
| **2x Flat-top Unprotected 18650 Cells** (for Pocket radio) | [18650 Battery Store](https://www.18650batterystore.com) · [GetFPV](https://www.getfpv.com) | [nkon.nl (EU)](https://www.nkon.nl) · [Akkuteile (DE)](https://www.akkuteile.de) · [FPV24 (DE)](https://www.fpv24.com) | Pocket radio ships without cells. |

## 5. Flight Batteries, Charger & Bench Safety Gear

| Part | US Shops | Germany / EU Shops | Notes |
| --- | --- | --- | --- |
| **1-2x 4S 4000-5000 mAh LiPo (>= 20C, XT60, JST-XH)** | [Gens Ace / Tattu US](https://www.genstattu.com) · [GetFPV](https://www.getfpv.com) · [NewBeeDrone](https://newbeedrone.com) | [Stefans LiPo Shop / SLS (DE)](https://www.stefansliposhop.de) · [Gens Ace EU (DE)](https://www.gensace.de) · [FPV24 (DE)](https://www.fpv24.com) | **4S ONLY** with **XT60** connector (avoid XT90 packs unless using a rated adapter or re-soldering). |
| **ISDT 608AC AC/DC Balance Charger** | [GetFPV](https://www.getfpv.com) · [ReadyMadeRC](https://www.readymaderc.com) · Amazon US | [Stefans LiPo Shop (DE)](https://www.stefansliposhop.de) · [RC-Kleinkram (DE)](https://www.rc-kleinkram.de) · [RCfox (DE)](https://www.rcfox.de) · [Rotorama (EU)](https://www.rotorama.de) | Built-in AC supply + XT60 output + 4S JST-XH balance port. |
| **Safety & Assembly Basics** (XT60 smoke stopper, LiPo fireproof bag, spare 1045 CW/CCW props, M2.5 nylon standoffs, battery straps, multimeter) | [GetFPV](https://www.getfpv.com) · [NewBeeDrone](https://newbeedrone.com) · Amazon US | [FPV24 (DE)](https://www.fpv24.com) · [Rotorama (EU)](https://www.rotorama.de) · [BerryBase (DE)](https://www.berrybase.de) · [Reichelt (DE)](https://www.reichelt.de) | Always use a smoke stopper on first battery connection. |

## 6. Regional Compliance Gear

- **United States:** Register at [FAA DroneZone](https://faadronezone-access.faa.gov/), complete free TRUST (or Part 107), and buy an **FAA-approved Broadcast Remote ID** module verified on [uasdoc.faa.gov](https://uasdoc.faa.gov/) (e.g., **Flite Test FT EZ ID** at [GetFPV](https://www.getfpv.com) / [Flite Test Store](https://store.flitetest.com), **Dronetag BS/Beacon** at [GetFPV](https://www.getfpv.com), or standalone Holy Stone Remote ID after confirming its active FAA DOC).
- **Germany / EU:** Register as UAS operator with [LBA](https://www.lba.de) for your e-ID, attach a fireproof aluminum e-ID plate ([FPV24](https://www.fpv24.com) / [drohnen-plakette.de](https://www.drohnen-plakette.de)), carry mandatory **Drohnen-Haftpflichtversicherung**, complete EU A1/A3, and check flight zones on [DIPUL](https://maptool-dipul.dfs.de).

## 7. Optional Owned-Runtime Bench Kit (Later Stage)

Only needed when developing C++17 firmware under `firmware/runtime/`:
- **Raspberry Pi Pico 2** (non-wireless): [PiShop.us](https://www.pishop.us) / [BerryBase (DE)](https://www.berrybase.de)
- **Adafruit CP2102N Friend (`#5335`)**: [Adafruit (US)](https://www.adafruit.com/product/5335) / [BerryBase (DE)](https://www.berrybase.de) / [Eckstein-Shop (DE)](https://eckstein-shop.de)
- **SparkFun 24 MHz 8-ch Logic Analyzer (`TOL-18627`)**: [SparkFun (US)](https://www.sparkfun.com/usb-logic-analyzer-24mhz-8-channel.html) / [Eckstein-Shop (DE)](https://eckstein-shop.de)

---

## 8. Holybro Partner & Reseller Application (Open Farming PBC)

Official Holybro partner channels:
- **Sales / Partner Email:** `sales@holybro.com`
- **Official Reseller Application Form:** [https://holybro.com/pages/becoming-a-reseller](https://holybro.com/pages/becoming-a-reseller)
- **Technical Support:** `support@holybro.com`

### What to Prepare Before Applying
- Legal entity name and Public Benefit Company (PBC) / corporate registration details (EIN / VAT ID once finalized)
- Public website (`https://openfarm.ing`) and open-source companion repository (`https://github.com/stacksjs/drone`)
- Target regions: **United States** (915 MHz kits) and **Germany / European Union** (433 MHz kits)
- Initial pilot evaluation order (2 units: 1 US 915 MHz + 1 EU 433 MHz) plus projected farmer-cooperative / fleet volume
- Confirmation that we handle customer onboarding, software support, and first-line troubleshooting directly

### Ready-to-Send Email Template

```text
To: sales@holybro.com
From: chris@openfarm.ing
Subject: Reseller & OEM Partnership Inquiry - Open Farming (Public Benefit Company) / X500 V2 & Pixhawk 6C

Hello Holybro Sales & Partnership Team,

My name is Chris Breuer, founder of Open Farming (https://openfarm.ing). We are transitioning Open Farming into a Public Benefit Company focused on building affordable, open-source field scouting, mapping, and autonomy tools for independent farmers in both the United States and Germany / Europe. We are looking to raise funds early next year to build our initial agricultural fleet and launch grower deployments across both regions.

We have standardized our companion-computer architecture (Raspberry Pi 5 + Pi AI Camera running our open-source Stacks Drone software at https://github.com/stacksjs/drone) around the Holybro X500 V2 Development Kit with the full-size Pixhawk 6C, M10 Standard GPS (12040), PM02 V3, and SiK V3 telemetry radios.

We would like to apply to become an authorized Holybro partner / reseller ahead of our initial fleet build so we can source our fleet hardware directly and also bundle, support, and resell Holybro X500 V2 kits, Pixhawk 6C/6X flight controllers, M10 GPS units, power modules, and spare parts to farmers and agricultural cooperatives in both the US (915 MHz) and EU/Germany (433 MHz).

Could you please share what Holybro requires to onboard us as a partner or reseller, including:

1. Required business documentation (for a US Public Benefit Company preparing to raise funds early next year for an initial fleet and serving both US and EU/Germany customers).
2. Wholesale / dealer and fleet pricing tiers, minimum order quantities (MOQ), and lead times for:
   - PX4 Development Kit X500 V2 (Pixhawk 6C + M10 GPS) in both 915 MHz (SKU 30189) and 433 MHz (SKU 30188)
   - X500 V2 ARF Kit (SKU 30125), Pixhawk 6C (11054 / 11055), PM02 V3 (15010), M10 Standard GPS (12040), and SiK V3 pairs (17012 / 17013)
   - Replacement ESCs (520081), motors (520085 / 520086), PDBs (18069A), and 1045 propellers (530084)
3. Current stock availability and fulfillment options for both US and Germany/EU delivery (and whether we can start right away with an initial 2-kit evaluation order: one 915 MHz US unit and one 433 MHz EU unit, ahead of our initial fleet order next year).
4. Hardware revision confirmation for current production lots (specifically confirming ICM-42688-P + BMI088 IMU pairing on Pixhawk 6C, M10 12040 with safety switch/buzzer, and supplied power-module lead ratings).
5. Warranty, RMA, and spare-parts support terms for partner resellers.

We will also submit our details through your reseller page (https://holybro.com/pages/becoming-a-reseller). I would be glad to schedule a brief call or provide any company and forecast information you need.

Best regards,

Chris Breuer
Founder, Open Farming
https://openfarm.ing
chris@openfarm.ing
```
