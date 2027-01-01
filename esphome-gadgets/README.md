# ESPHome Gadgets for Home Assistant (ESP32-C3 SuperMini)

Seven low-power DIY Home Assistant sensors sharing one `base.yaml` (~$3.62/year total electricity at $0.18/kWh).

| File | Gadget | Wiring | Est. yearly power |
| --- | --- | --- | --- |
| `1-climate.yaml` | AHT20 room temperature & humidity | `3.3V`, `GND`, `SDA -> GPIO6`, `SCL -> GPIO7` | ~$0.47 (0.3 W) |
| `2-presence.yaml` | LD2410 mmWave presence radar | **`5V`**, `GND`, `TX -> GPIO20`, `RX -> GPIO21` | ~$0.95 (0.6 W) |
| `3-bt-proxy.yaml` | Bluetooth proxy | Board + USB power only | ~$0.79 (0.5 W) |
| `4-door.yaml` | Battery deep-sleep door sensor | Reed switch between `GPIO3` and `GND` | Battery ($0 wall) |
| `5-leak.yaml` | Under-sink leak alarm | `3.3V` probe + `GPIO1` probe (100kΩ pulldown to `GND`) | ~$0.47 (0.3 W) |
| `6-ir-remote.yaml` | Learning IR remote | IR receiver `GPIO5`, IR LED `GPIO4` | ~$0.47 (0.3 W) |
| `7-power-meter.yaml` | Smart meter LED pulse reader | Light sensor `GPIO10` (1000 imp/kWh) | ~$0.47 (0.3 W) |

## Quick setup

1. Install ESPHome: `pip install esphome`
2. Copy `secrets.yaml.example` to `secrets.yaml` and fill in your Wi-Fi, 32-byte base64 API key, and OTA password (never commit `secrets.yaml`).
3. Validate any device before flashing:
   ```powershell
   esphome config 1-climate.yaml
   ```
4. Plug the ESP32-C3 SuperMini in over USB for the first flash only:
   ```powershell
   esphome run 1-climate.yaml
   ```
5. Open Home Assistant — the device appears automatically; click **Add**. Future updates run over Wi-Fi OTA.
