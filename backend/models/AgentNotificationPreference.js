const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
  portalEnabled: { type: Boolean, default: true },
  emailEnabled: { type: Boolean, default: true },
  categories: {
    deadlines: { type: Boolean, default: true },
    documents: { type: Boolean, default: true },
    messages: { type: Boolean, default: true },
    scheduling: { type: Boolean, default: true },
    packages: { type: Boolean, default: true },
    access: { type: Boolean, default: true }
  },
  dashboardWidgets: {
    actions: { type: Boolean, default: true },
    schedule: { type: Boolean, default: true },
    closings: { type: Boolean, default: true },
    work: { type: Boolean, default: true },
    referrals: { type: Boolean, default: true },
    activity: { type: Boolean, default: true }
  }
}, { timestamps: true });

module.exports = mongoose.model('AgentNotificationPreference', schema);
