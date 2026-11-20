/*
  Tilt Pilot controller  -  ESP32S (NodeMCU-32S) + MPU6050
  ---------------------------------------------------------
  Reads the MPU6050, fuses gyro + accelerometer into roll / pitch angles
  and streams them over USB serial 100 times a second. The browser game
  reads these lines through Web Serial.

  Wiring
    MPU6050 VCC -> 3V3
    MPU6050 GND -> GND
    MPU6050 SCL -> GPIO 22
    MPU6050 SDA -> GPIO 21
    (XDA, XCL, AD0, INT stay unconnected)

  Serial output, 115200 baud
    T,<roll>,<pitch>   angles in degrees, 100 lines per second
    BTN                BOOT button was pressed (start / restart / re-centre)
    READY              sensor found and calibrated
    ERR,<message>      sensor problem

  Board: "ESP32 Dev Module" or "NodeMCU-32S".  No extra libraries needed.
*/

#include <Wire.h>

// ---------- settings ----------
const int      SDA_PIN        = 21;
const int      SCL_PIN        = 22;
const int      BTN_PIN        = 0;       // on-board BOOT button
const uint32_t BAUD           = 115200;
const uint32_t SEND_PERIOD_US = 10000;   // 10 ms = 100 Hz
const float    GYRO_WEIGHT    = 0.98f;   // complementary filter: gyro share

// ---------- MPU6050 registers ----------
const uint8_t REG_SMPLRT_DIV   = 0x19;
const uint8_t REG_CONFIG       = 0x1A;
const uint8_t REG_GYRO_CONFIG  = 0x1B;
const uint8_t REG_ACCEL_CONFIG = 0x1C;
const uint8_t REG_ACCEL_XOUT_H = 0x3B;
const uint8_t REG_PWR_MGMT_1   = 0x6B;

const float GYRO_LSB_PER_DPS = 65.5f;    // at +-500 deg/s

// ---------- state ----------
uint8_t  mpuAddr     = 0x68;
bool     mpuOk       = false;
float    gyroBiasX   = 0, gyroBiasY = 0;
float    rollDeg     = 0, pitchDeg  = 0;
uint32_t lastSample  = 0;
uint32_t lastRetry   = 0;
uint8_t  failCount   = 0;

bool     btnWasDown  = false;
uint32_t btnLastEdge = 0;

// ---------- I2C helpers ----------
bool i2cPresent(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}

bool writeReg(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(mpuAddr);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

// Reads accel (x,y,z) and gyro (x,y,z) in one 14-byte burst.
bool readMotion(int16_t &ax, int16_t &ay, int16_t &az,
                int16_t &gx, int16_t &gy, int16_t &gz) {
  Wire.beginTransmission(mpuAddr);
  Wire.write(REG_ACCEL_XOUT_H);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((int)mpuAddr, 14) != 14) return false;

  uint8_t b[14];
  for (int i = 0; i < 14; i++) b[i] = Wire.read();

  ax = (int16_t)((b[0]  << 8) | b[1]);
  ay = (int16_t)((b[2]  << 8) | b[3]);
  az = (int16_t)((b[4]  << 8) | b[5]);
  // b[6], b[7] = temperature, not used
  gx = (int16_t)((b[8]  << 8) | b[9]);
  gy = (int16_t)((b[10] << 8) | b[11]);
  gz = (int16_t)((b[12] << 8) | b[13]);
  return true;
}

// Angles from gravity alone (noisy, but never drifts).
void accelAngles(int16_t ax, int16_t ay, int16_t az, float &r, float &p) {
  float fx = ax, fy = ay, fz = az;
  r = atan2f(fy, fz) * RAD_TO_DEG;
  p = atan2f(-fx, sqrtf(fy * fy + fz * fz)) * RAD_TO_DEG;
}

bool initMPU() {
  if      (i2cPresent(0x68)) mpuAddr = 0x68;
  else if (i2cPresent(0x69)) mpuAddr = 0x69;   // AD0 pulled high
  else return false;

  if (!writeReg(REG_PWR_MGMT_1, 0x01)) return false;  // wake up, gyro clock
  delay(50);
  writeReg(REG_CONFIG,       0x03);   // low-pass filter ~44 Hz
  writeReg(REG_SMPLRT_DIV,   0x04);   // 200 Hz internal sample rate
  writeReg(REG_GYRO_CONFIG,  0x08);   // +-500 deg/s
  writeReg(REG_ACCEL_CONFIG, 0x00);   // +-2 g
  delay(50);

  // Gyro bias: average ~0.8 s of readings. Keep the board still here.
  long sumX = 0, sumY = 0;
  int  good = 0;
  int16_t ax, ay, az, gx, gy, gz;
  for (int i = 0; i < 400; i++) {
    if (readMotion(ax, ay, az, gx, gy, gz)) { sumX += gx; sumY += gy; good++; }
    delay(2);
  }
  if (good < 100) return false;
  gyroBiasX = (float)sumX / good;
  gyroBiasY = (float)sumY / good;

  // Start the filter at the real angle so it doesn't have to "catch up".
  if (!readMotion(ax, ay, az, gx, gy, gz)) return false;
  accelAngles(ax, ay, az, rollDeg, pitchDeg);

  failCount  = 0;
  lastSample = micros();
  return true;
}

void checkButton() {
  bool down = digitalRead(BTN_PIN) == LOW;
  uint32_t now = millis();
  if (down != btnWasDown && now - btnLastEdge > 40) {   // debounce
    btnLastEdge = now;
    btnWasDown  = down;
    if (down) Serial.println("BTN");
  }
}

void setup() {
  Serial.begin(BAUD);
  pinMode(BTN_PIN, INPUT_PULLUP);

  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(400000);
  delay(100);

  mpuOk = initMPU();
  if (mpuOk) Serial.println("READY");
}

void loop() {
  checkButton();

  // Sensor missing or dropped out: report and keep retrying once a second.
  if (!mpuOk) {
    if (millis() - lastRetry > 1000) {
      lastRetry = millis();
      Serial.println("ERR,MPU6050 not found - check VCC, GND, SDA=21, SCL=22");
      mpuOk = initMPU();
      if (mpuOk) Serial.println("READY");
    }
    return;
  }

  uint32_t now = micros();
  if (now - lastSample < SEND_PERIOD_US) return;
  float dt = (now - lastSample) * 1e-6f;
  lastSample = now;

  int16_t ax, ay, az, gx, gy, gz;
  if (!readMotion(ax, ay, az, gx, gy, gz)) {
    if (++failCount > 20) mpuOk = false;   // loose wire -> go back to retrying
    return;
  }
  failCount = 0;

  float gyroX = (gx - gyroBiasX) / GYRO_LSB_PER_DPS;   // deg/s around X
  float gyroY = (gy - gyroBiasY) / GYRO_LSB_PER_DPS;   // deg/s around Y

  float accRoll, accPitch;
  accelAngles(ax, ay, az, accRoll, accPitch);

  // Complementary filter: gyro for fast response, accelerometer to stop drift.
  rollDeg  = GYRO_WEIGHT * (rollDeg  + gyroX * dt) + (1.0f - GYRO_WEIGHT) * accRoll;
  pitchDeg = GYRO_WEIGHT * (pitchDeg + gyroY * dt) + (1.0f - GYRO_WEIGHT) * accPitch;

  Serial.printf("T,%.2f,%.2f\n", rollDeg, pitchDeg);
}
