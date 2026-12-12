const mongoose = require('mongoose');

const orderCounterSchema = new mongoose.Schema({
    _id: { type: String },
    value: { type: Number, required: true }
});

module.exports = mongoose.model('OrderCounter', orderCounterSchema);
