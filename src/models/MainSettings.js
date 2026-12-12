const mongoose = require('mongoose');

var MainSettingsSchema = new mongoose.Schema({
    TornamentStartTime:{
        type: Date,
        required: 'This field is required'
    },
    timeBetweenGames: {     //minutes
        type: Number,
        required: 'This field is required'
    },
    gameDurationGroupStage: {   //minutes
        type: Number,
        required: 'This field is required'
    },
    gameDurationQuarterfinals: {    //minutes
        type: Number,
        required: 'This field is required'
    },
    gameDurationSemifinals: {    //minutes  gameDurationSemifinals
        type: Number,
        required: 'This field is required'
    },
    // gameDurationRankings: {    //minutes
    //     type: Number,
    //     required: 'This field is required'
    // },
    gameDurationFinal: {    //minutes
        type: Number,
        required: 'This field is required'
    },
    timeBetweenGamePhases: {    //minutes
        type: Number,
        required: 'This field is required'
    },
    goalsforSekt: {
        type: Number,
        required: 'This field is required'
    },
    groups: {
        type: [String],
        default: []
    },
    scheduleTemplate: {
        type: String,
        default: '4groups_4teams.yaml'
    },
    certificateTemplate: {
        type: String,
        default: 'certificate_template.html'
    },
    presentationTemplate: {
        type: String,
        default: 'template.pptx'
    },
    publicPageOptions: {
        showAdvertisingPosters: {
            type: Boolean,
            default: true
        },
        showRankingTable: {
            type: Boolean,
            default: false
        },
        showLiveGame: {
            type: Boolean,
            default: false
        },
        showAnniversaryLogo: {
            type: Boolean,
            default: false
        }
    },
    liveGamePageOptions: {
        showTeamLogos: {
            type: Boolean,
            default: false
        }
    },
    soundOptions: {
        start: { type: Boolean, default: true },
        pause: { type: Boolean, default: true },
        resume: { type: Boolean, default: true },
        end: { type: Boolean, default: true },
        kitchenOrder: { type: Boolean, default: false }
    },
    receiptPrinterEnabled: {
        type: Boolean,
        default: true
    },
    feedbackOptions: {
        enableFeedback: {
            type: Boolean,
            default: true
        }
    },
    beerRankingOptions: {
        enabled: {
            type: Boolean,
            default: true
        },
        frozen: {
            type: Boolean,
            default: false
        }
    },
    myTeamPageOptions: {
        myTeamEnabled: {
            type: Boolean,
            default: false
        },
        allowImageUpload: {
            type: Boolean,
            default: false
        },
        allowLogoUpload: {
            type: Boolean,
            default: false
        },
        allowPlayerAdd: {
            type: Boolean,
            default: false
        },
        allowCertificateDownload: {
            type: Boolean,
            default: false
        },
        showBeerRanking: {
            type: Boolean,
            default: false
        }
    }
});

mongoose.model('MainSettings', MainSettingsSchema);