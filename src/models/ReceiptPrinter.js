const mongoose = require('mongoose');

const ReceiptPrinterJobSchema = new mongoose.Schema({
    type: {
        type: String,
        enum: ['text', 'qr', 'barcode', 'receipt'],
        required: true
    },
    payload: {
        type: mongoose.Schema.Types.Mixed,
        required: true
    },
    status: {
        type: String,
        enum: ['queued', 'printing', 'completed', 'failed', 'uncertain'],
        default: 'queued',
        required: true
    },
    message: {
        type: String,
        default: ''
    },
    sensitive: {
        type: Boolean,
        default: false
    },
    startedAt: Date,
    finishedAt: Date
}, { timestamps: true });

ReceiptPrinterJobSchema.index({ status: 1, createdAt: 1 });

// Single document: connection state of the ESP32 and the hash of its device key
const ReceiptPrinterStatusSchema = new mongoose.Schema({
    _id: {
        type: String,
        default: 'receipt-printer'
    },
    lastSeenAt: Date,
    ready: {
        type: Boolean,
        default: false
    },
    deviceKeyHash: String,
    deviceKeyCreatedAt: Date
}, { versionKey: false });

mongoose.model('ReceiptPrinterJob', ReceiptPrinterJobSchema);
mongoose.model('ReceiptPrinterStatus', ReceiptPrinterStatusSchema);
