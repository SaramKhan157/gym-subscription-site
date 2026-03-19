const mongoose = require('mongoose');

const PageViewSchema = new mongoose.Schema(
  {
    path: { type: String, required: true, trim: true },
    pageType: { type: String, default: 'page' },
    referrer: { type: String, default: '' },
    referrerHost: { type: String, default: 'Direct' },
    visitorId: { type: String, required: true, index: true },
    deviceType: { type: String, default: 'desktop' },
    countryHint: { type: String, default: '' },
    userAgent: { type: String, default: '' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PageView', PageViewSchema);
