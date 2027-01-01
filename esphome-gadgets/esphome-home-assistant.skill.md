---
name: esphome-home-assistant
description: Design, edit, and validate ESPHome YAML configs for ESP32-C3 SuperMini Home Assistant gadgets safely.
---

# ESPHome & Home Assistant Skill (My Agent)

Use this skill whenever the owner asks to build, edit, troubleshoot, or expand an ESPHome / Home Assistant DIY gadget (climate sensor, LD2410 presence radar, Bluetooth proxy, battery door sensor, water-leak alarm, IR remote learner, or electricity pulse meter).

## Hard Rules

1. **Board default:** ESP32-C3 SuperMini (`board: esp32-c3-devkitm-1`, `framework: type: esp-idf`).
2. **Shared base file:** Always include `base.yaml` via `packages: { base: !include base.yaml }`. Never duplicate `wifi:`, `api:`, or `ota:` inside individual gadget YAML files.
3. **Secrets safety:** Wi-Fi, API encryption keys, and OTA passwords live only in `secrets.yaml` (gitignored). Never read, print, paste, or commit `secrets.yaml`.
4. **Always validate before finishing:** After every YAML edit, run `esphome config <file>.yaml` and fix **every error and every warning** before telling the owner it is ready.
5. **Never flash autonomously:** Never run `esphome run` yourself — give the owner the exact command so they flash the board over USB or trigger OTA intentionally.
6. **Hardware guardrails:**
   - Avoid ESP32-C3 strapping pins **GPIO2, GPIO8, GPIO9**.
   - Power **LD2410** mmWave radars from **5 V** (3.3 V causes unstable readings).
   - Keep **one board = one job** (never combine a Bluetooth proxy with multiple sensors on one C3).
7. **IR remote learning workflow:** Tell the owner to run `esphome logs <file>.yaml`, press each remote button, then parse the dumped NEC/protocol codes to add clean `button:` template entities.
8. **Power meter math:** Default assumes `1000 imp/kWh` (`multiply: 60` for W, `multiply: 0.001` for kWh). Adjust proportionally if the meter prints `2000` or `3200 imp/kWh`.
