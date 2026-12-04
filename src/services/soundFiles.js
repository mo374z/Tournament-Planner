const path = require('path');

const soundsDir = path.join(__dirname, '../static/sounds');
const soundNames = {
    start: 'startsound',
    pause: 'pausesound',
    resume: 'resumesound',
    end: 'endsound',
    kitchenOrder: 'kitchenordersound'
};

module.exports = { soundsDir, soundNames };
