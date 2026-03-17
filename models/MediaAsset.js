const mongoose = require('mongoose');

const MediaAssetSchema = new mongoose.Schema(
  {
    filename: { type: String, required: true, unique: true },
    url: { type: String, required: true },
    folder: { type: String, default: 'General' },
    tags: { type: [String], default: [] },
  },
  { timestamps: true }
);

module.exports = mongoose.model('MediaAsset', MediaAssetSchema);
