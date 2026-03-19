const mongoose = require('mongoose');

const MemberSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    passwordHash: { type: String, required: true },
    planName: { type: String, default: '' },
    planPrice: { type: String, default: '' },
    planPeriod: { type: String, default: '' },
    planAmountPence: { type: Number, default: 0 },
    stripePriceId: { type: String, default: null },
    stripeCustomerId: { type: String, default: null },
    subscriptionId: { type: String, default: null },
    status: { type: String, default: 'pending' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Member', MemberSchema);
