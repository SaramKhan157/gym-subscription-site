const mongoose = require('mongoose');

const WebhookLogSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true, unique: true },
    eventType: { type: String, required: true },
    status: { type: String, required: true },
    payload: { type: Object, required: true },
    errorMessage: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('WebhookLog', WebhookLogSchema);
