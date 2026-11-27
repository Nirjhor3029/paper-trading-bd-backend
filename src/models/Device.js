const mongoose = require('mongoose');

/** Push notification tokens (FCM) registered by the app. */
const deviceSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  fcmToken: { type: String, required: true, unique: true },
  platform: { type: String, enum: ['android', 'ios', 'web'], default: 'android' },
  lastSeenAt: { type: Date, default: Date.now },
}, {
  timestamps: true,
  collection: 'devices',
});

module.exports = mongoose.model('Device', deviceSchema);
