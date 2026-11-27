const mongoose = require('mongoose');

/** In-app notifications (price alerts, filled pending orders). */
const notificationSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  type: { type: String, enum: ['PRICE_ALERT', 'ORDER_FILLED', 'ORDER_REJECTED'], required: true },
  title: { type: String, required: true },
  body: { type: String, required: true },
  data: { type: mongoose.Schema.Types.Mixed, default: {} },
  readAt: { type: Date, default: null },
}, {
  timestamps: true,
  collection: 'notifications',
});

notificationSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('Notification', notificationSchema);
