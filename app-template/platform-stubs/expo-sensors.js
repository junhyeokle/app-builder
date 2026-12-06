// @app-builder-platform-file - web stand-in for expo-sensors (see common.js).
// On the web the real addListener throws. Here every sensor reports itself
// unavailable and addListener returns a subscription that never fires.
const { rejectWith, resolveWith, denied, noSubscription, stubModule } = require('./common');

const sensor = () => ({
  isAvailableAsync: resolveWith(false),
  addListener: noSubscription,
  removeAllListeners: () => {},
  removeSubscription: () => {},
  setUpdateInterval: () => {},
  hasListeners: () => false,
  getListenerCount: () => 0,
  requestPermissionsAsync: resolveWith(denied),
  getPermissionsAsync: resolveWith(denied),
});

module.exports = stubModule('expo-sensors', {
  Accelerometer: sensor(),
  Gyroscope: sensor(),
  DeviceMotion: { ...sensor(), Gravity: 9.80665 },
  Magnetometer: sensor(),
  MagnetometerUncalibrated: sensor(),
  Barometer: sensor(),
  LightSensor: sensor(),
  Pedometer: { ...sensor(), watchStepCount: noSubscription, getStepCountAsync: rejectWith('Pedometer.getStepCountAsync') },
  DeviceMotionOrientation: { Portrait: 0, RightLandscape: 90, UpsideDown: 180, LeftLandscape: -90 },
});
