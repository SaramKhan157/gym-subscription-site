const mongoose = require('mongoose');

const StatSchema = new mongoose.Schema(
  {
    value: String,
    label: String,
  },
  { _id: false }
);

const TextCardSchema = new mongoose.Schema(
  {
    title: String,
    text: String,
  },
  { _id: false }
);

const TrainerSchema = new mongoose.Schema(
  {
    name: String,
    role: String,
    photoUrl: String,
  },
  { _id: false }
);

const PricingTierSchema = new mongoose.Schema(
  {
    name: String,
    price: String,
    period: String,
    stripePriceId: String,
    featured: Boolean,
    features: [String],
  },
  { _id: false }
);

const FaqSchema = new mongoose.Schema(
  {
    question: String,
    answer: String,
  },
  { _id: false }
);

const SocialLinkSchema = new mongoose.Schema(
  {
    label: String,
    url: String,
  },
  { _id: false }
);

const SiteContentSchema = new mongoose.Schema(
  {
    hero: {
      pill: String,
      headline: String,
      subhead: String,
      ctaPrimary: String,
      ctaSecondary: String,
    },
    stats: [StatSchema],
    about: {
      title: String,
      text: String,
      cards: [TextCardSchema],
    },
    classes: {
      title: String,
      text: String,
      items: [String],
    },
    trainers: {
      title: String,
      text: String,
      items: [TrainerSchema],
    },
    facility: {
      title: String,
      text: String,
      images: [String],
    },
    pricing: {
      title: String,
      text: String,
      tiers: [PricingTierSchema],
    },
    testimonials: {
      title: String,
      text: String,
      items: [String],
    },
    faq: {
      title: String,
      items: [FaqSchema],
    },
    contact: {
      title: String,
      text: String,
      addressLine1: String,
      addressLine2: String,
      hours: String,
      phone: String,
      email: String,
      mapEnabled: Boolean,
      mapEmbedUrl: String,
      mapLink: String,
    },
    social: {
      type: [SocialLinkSchema],
      default: [],
    },
    footer: {
      copyright: String,
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('SiteContent', SiteContentSchema);
