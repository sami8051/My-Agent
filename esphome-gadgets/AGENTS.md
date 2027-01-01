# ESPHome Home Assistant Gadgets (ESP32-C3 SuperMini)

Rules for AI assistants working in this folder:

- Board: **ESP32-C3 SuperMini** (`board: esp32-c3-devkitm-1`, `esp-idf` framework).
- Every device starts from `base.yaml` via `packages`. Never copy `wifi`, `api`, or `ota` into a device file.
- Secrets live in `secrets.yaml` (gitignored). Never print, copy, or commit `secrets.yaml`.
- After every edit, run: `esphome config <file>.yaml` and fix every error **and** every warning before saying it is done.
- Never run `esphome run` yourself — the owner flashes the board over USB the first time (subsequent updates go over Wi-Fi OTA).
- Avoid strapping pins **GPIO2**, **GPIO8**, and **GPIO9**.
- Power the **LD2410** radar from **5 V** (not 3.3 V).
- One device, one file, one board, one job (do not stack a Bluetooth proxy with many sensors on one C3).
