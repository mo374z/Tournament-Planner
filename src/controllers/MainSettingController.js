const express = require('express');
var router = express.Router();
const mongoose = require('mongoose');
const MainSettings = mongoose.model('MainSettings');
const genCounters = mongoose.model('generalCounters');
const { commonMiddleware } = require('../middleware/auth');
const path = require('path');
const fs = require('fs');
const { parseLocalInput } = require('../services/timezone');
const { soundsDir, soundNames } = require('../services/soundFiles');
const printerSocket = require('../services/receiptPrinterSocket');
const {
    templatesDir,
    mediaExtensions,
    listTemplates: listDesignTemplates,
    resolveTemplatePath,
    listMedia,
    resolveMediaPath
} = require('../services/designTemplates');

commonMiddleware(router, ['admin']); // Only admins can access the main settings page

const defaultStartTime = new Date('2026-01-17T08:00:00.000Z'); //in unserer Zeitzone: 17.01.2026 08:00 Uhr
const defaultTimeBetweenGames = 2 * 60 * 1000; 
const defaultGameDurationGroupStage = 8 * 60 * 1000; 
const defaultGameDurationQuarterfinals = 10 * 60 * 1000;
const defaultGameDurationSemiFinals = 10 * 60 * 1000;
const defaultGameDurationFinal = 10 * 60 * 1000;
const defaultTimeBetweenGamePhases = 5 * 60 * 1000;
const defaultgoalsforSekt = 10;


const { listDbs, listBackups, backupDb, restoreDb, createDb, backupPathArchive, backupPathJSON } = require('../models/db'); // Import the listDbs function from the db.js file
const { listTemplates } = require('../services/tournamentTemplate');

function createDefaultMainSettings() {
    return new MainSettings({
        TornamentStartTime: defaultStartTime,
        timeBetweenGames: defaultTimeBetweenGames,
        gameDurationGroupStage: defaultGameDurationGroupStage,
        gameDurationQuarterfinals: defaultGameDurationQuarterfinals,
        gameDurationSemifinals: defaultGameDurationSemiFinals,
        gameDurationFinal: defaultGameDurationFinal,
        timeBetweenGamePhases: defaultTimeBetweenGamePhases,
        goalsforSekt: defaultgoalsforSekt,
        groups: [],
        publicPageOptions: {
            showAdvertisingPosters: true,
            showRankingTable: false,
            showLiveGame: false,
            showAnniversaryLogo: false,
        },
        liveGamePageOptions: {
            showTeamLogos: true
        },
        feedbackOptions: {
            enableFeedback: true
        },
        myTeamPageOptions: {
            myTeamEnabled: false,
            allowImageUpload: false,
            allowLogoUpload: false,
            showBeerRanking: false
        }
    });
}

// GET route to fetch MainSettings data and render the edit page
router.get('/', async (req, res) => {
    try {
        // Fetch the MainSettings data from the database
        let mainSettings = await MainSettings.findOne({});

        // If no MainSettings data found, create a new MainSettings with default values
        if (!mainSettings) {
            mainSettings = createDefaultMainSettings();
            await mainSettings.save();
            console.log('Default MainSettings created:', mainSettings);
        }

        

        let generalCounters = await genCounters.findOne({});
        if (!generalCounters) {
            generalCounters = new genCounters({
                allGoals: 0,
                gamesPlayed: 0,
                goalSektCounter: 0,
                wonSektBottles: 0,
                totalPageViews: 0,
                uniqueVisitors: 0
            });
            await generalCounters.save();
        }

        
        const dbs = await listDbs();  // Get a list of all databases

        const dbName = mongoose.connection.db.databaseName;

        const backupDbs = listBackups();  // Get a list of all backup databases

        // Render the edit page with the MainSettings data
        res.render('layouts/editMainSettings', {
            mainSettings, generalCounters, dbs, dbName, backupDbs, scheduleTemplates: listTemplates(),
            soundError: req.query.soundError === '1', soundSaved: req.query.soundSaved === '1',
            certificateTemplates: listDesignTemplates('certificate').map(file => ({
                file,
                active: file === (mainSettings.certificateTemplate || 'certificate_template.html')
            })),
            presentationTemplates: listDesignTemplates('presentation').map(file => ({
                file,
                active: file === (mainSettings.presentationTemplate || 'template.pptx')
            })),
            templateMedia: listMedia(),
            templateManagementError: req.query.templateError === '1',
            templateManagementSaved: req.query.templateSaved === '1'
        });
    } catch (err) {
        console.error('Error fetching MainSettings data:', err);
        res.status(500).send('Internal Server Error');
    }
});


router.post('/receipt-printer', express.urlencoded({ extended: false }), async (req, res) => {
    if (!req.body || req.body.enabled !== 'false' ||
        (req.body.enabledCheckbox !== undefined && req.body.enabledCheckbox !== 'true')) {
        return res.status(400).send('Ungültige Bondrucker-Einstellung.');
    }
    try {
        const settings = (await MainSettings.findOne({})) || createDefaultMainSettings();
        const wasEnabled = settings.receiptPrinterEnabled !== false;
        settings.receiptPrinterEnabled = req.body.enabledCheckbox === 'true';
        await settings.save();
        if (wasEnabled !== settings.receiptPrinterEnabled) await printerSocket.disablePrinter();
        res.redirect('/mainSettings#cashier-printer');
    } catch (error) {
        console.error('Bondrucker-Einstellung konnte nicht gespeichert werden:', error);
        res.status(500).send('Bondrucker-Einstellung konnte nicht vollständig gespeichert werden. Bitte Einstellung prüfen.');
    }
});

router.post('/createDb', async (req, res) => {      // Create a new database for the tournament
    try {
        const dbName = req.body.dbName;
        const dbs = await listDbs();
        if (dbs.some(db => db.name === dbName)) {
          res.status(400).send('A database with this name already exists');
        } else {
          await createDb(dbName);
          res.redirect('/mainSettings');
        }
      } catch (err) {
        console.error(err);
        res.status(500).send('Error creating database');
      }
    });


const { switchDb } = require('../models/db');
// Switch to a different database
router.post('/switchDb', async (req, res) => {      
    try {
        await switchDb(req.body.dbName);
        res.redirect('/mainSettings');
    } catch (err) {
        res.status(500).send('Error switching database');
    }
}); 

router.post('/backupDB', async (req, res) => {
    const dbName = mongoose.connection.db.databaseName;

    try {
        await backupDb(dbName, backupPathArchive, backupPathJSON, true); // Backup der Datenbank mit JSON-Datei
        setTimeout(() => {
            res.redirect('/mainSettings');
        }, 1000); // 1 Sekunde Verzögerung
    } catch (err) {
        console.error(err);
        res.status(500).send('Fehler beim Erstellen des Backups');
    }
});

router.post('/restoreDB', async (req, res) => {
    const dbName = req.body.dbRestoreName; // Name der Backup-Datei
    const backupFile = path.join(backupPathArchive, path.basename(`${dbName}`)); // Hier wird der Name der Backup-Datei gesetzt
    
    try {
        await restoreDb(backupFile); // Wiederherstellen der DB mit dem ursprünglichen Namen
        setTimeout(() => {
            res.redirect('/mainSettings');
        }, 1000); // 1 Sekunde Verzögerung
    } catch (err) {
        console.error(err);
        res.status(500).send('Fehler beim Wiederherstellen der Datenbank');
    }
});

// POST route to handle form submission and update MainSettings
router.post('/', async (req, res) => {
    try {
        const {
            scheduleTemplate,
            TornamentStartTime,
            timeBetweenGamesInMin,
            gameDurationGroupStageInMin,
            gameDurationQuarterfinalsInMin,
            gameDurationSemifinalsInMin,
            gameDurationFinalInMin,
            timeBetweenGamePhasesInMin,            
            goalsforSekt
        } = req.body;

        // Convert minutes to milliseconds
        const timeBetweenGames = parseInt(timeBetweenGamesInMin) * 60 * 1000; // minutes to milliseconds
        const gameDurationGroupStage = parseInt(gameDurationGroupStageInMin) * 60 * 1000; // minutes to milliseconds
        const gameDurationQuarterfinals = parseInt(gameDurationQuarterfinalsInMin) * 60 * 1000; // minutes to milliseconds
        const gameDurationSemifinals = parseInt(gameDurationSemifinalsInMin) * 60 * 1000; // minutes to milliseconds
        const gameDurationFinal = parseInt(gameDurationFinalInMin) * 60 * 1000; // minutes to milliseconds
        const timeBetweenGamePhases = parseInt(timeBetweenGamePhasesInMin) * 60 * 1000; // minutes to milliseconds

        // Find the MainSettings document and update its values
        const mainSettings = await MainSettings.findOne({});

        // If no MainSettings data found, create a new MainSettings with default values
        if (!mainSettings) {
            mainSettings = createDefaultMainSettings();
        }

        mainSettings.TornamentStartTime = parseLocalInput(TornamentStartTime);
        if (scheduleTemplate && listTemplates().some(t => t.file === scheduleTemplate)) {
            mainSettings.scheduleTemplate = scheduleTemplate;
        }
        mainSettings.timeBetweenGames = timeBetweenGames;
        mainSettings.gameDurationGroupStage = gameDurationGroupStage;
        mainSettings.gameDurationQuarterfinals = gameDurationQuarterfinals;
        mainSettings.gameDurationSemifinals = gameDurationSemifinals;
        mainSettings.gameDurationFinal = gameDurationFinal;
        mainSettings.timeBetweenGamePhases = timeBetweenGamePhases;
        mainSettings.goalsforSekt = goalsforSekt;

        // Save the updated MainSettings
        await mainSettings.save();
        
        // Invalidate cache after saving
        if (global.invalidateMainSettingsCache) {
            global.invalidateMainSettingsCache();
        }

        // Redirect to the main settings page after resetting counters
        res.redirect('/');
    } catch (err) {
        console.error('Error updating MainSettings:', err);
        res.status(500).send('Internal Server Error');
    }
});

// POST route to handle form submission and update Public Page Settings
router.post('/publicPageSettings', async (req, res) => {
    try {
        const { showAdvertisingPosters, showRankingTable, showLiveGame, showAnniversaryLogo } = req.body;

        // Find the MainSettings document and update its values
        let mainSettings = await MainSettings.findOne({});

        // If no MainSettings data found, create a new MainSettings with default values
        if (!mainSettings) {
            mainSettings = createDefaultMainSettings();
        }

        mainSettings.publicPageOptions = {
            showAdvertisingPosters: showAdvertisingPosters === 'on',
            showRankingTable: showRankingTable === 'on',
            showLiveGame: showLiveGame === 'on',
            showAnniversaryLogo: showAnniversaryLogo === 'on'
        };

        // Save the updated MainSettings
        await mainSettings.save();
        
        // Invalidate cache after saving
        if (global.invalidateMainSettingsCache) {
            global.invalidateMainSettingsCache();
        }

        // Redirect to the main settings page after resetting counters
        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error updating Public Page Settings:', err);
        res.status(500).send('Internal Server Error');
    }
});

// POST route to handle form submission and update Feedback Settings
router.post('/feedbackSettings', async (req, res) => {
    try {
        const { enableFeedback } = req.body;

        // Find the MainSettings document and update its values
        let mainSettings = await MainSettings.findOne({});

        // If no MainSettings data found, create a new MainSettings with default values
        if (!mainSettings) {
            mainSettings = createDefaultMainSettings();
        }

        // Ensure feedbackOptions exists
        if (!mainSettings.feedbackOptions) {
            mainSettings.feedbackOptions = {};
        }

        mainSettings.feedbackOptions.enableFeedback = enableFeedback === 'on';

        // Save the updated MainSettings
        await mainSettings.save();
        
        // Invalidate cache after saving
        if (global.invalidateMainSettingsCache) {
            global.invalidateMainSettingsCache();
        }

        // Redirect to the main settings page
        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error updating Feedback Settings:', err);
        res.status(500).send('Internal Server Error');
    }
});

// POST route to handle form submission and update Live Game Page Settings
router.post('/liveGamePageSettings', async (req, res) => {
    try {
        const { showTeamLogos } = req.body;

        // Find the MainSettings document and update its values
        let mainSettings = await MainSettings.findOne({});

        // If no MainSettings data found, create a new MainSettings with default values
        if (!mainSettings) {
            mainSettings = createDefaultMainSettings();
        }

        // Ensure liveGamePageOptions exists
        if (!mainSettings.liveGamePageOptions) {
            mainSettings.liveGamePageOptions = {};
        }

        mainSettings.liveGamePageOptions.showTeamLogos = showTeamLogos === 'on';

        // Save the updated MainSettings
        await mainSettings.save();
        
        // Invalidate cache after saving
        if (global.invalidateMainSettingsCache) {
            global.invalidateMainSettingsCache();
        }

        // Redirect to the main settings page
        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error updating Live Game Page Settings:', err);
        res.status(500).send('Internal Server Error');
    }
});
// POST route to handle MyTeam Settings
router.post('/myTeamSettings', async (req, res) => {
    try {
        const { myTeamEnabled, allowImageUpload, allowLogoUpload, allowPlayerAdd, allowCertificateDownload, showBeerRanking } = req.body;

        // Find the MainSettings document and update its values
        let mainSettings = await MainSettings.findOne({});

        // If no MainSettings data found, create a new MainSettings with default values
        if (!mainSettings) {
            mainSettings = createDefaultMainSettings();
        }

        // Ensure myTeamPageOptions exists
        if (!mainSettings.myTeamPageOptions) {
            mainSettings.myTeamPageOptions = {};
        }

        mainSettings.myTeamPageOptions.myTeamEnabled = myTeamEnabled === 'on';
        mainSettings.myTeamPageOptions.allowImageUpload = allowImageUpload === 'on';
        mainSettings.myTeamPageOptions.allowLogoUpload = allowLogoUpload === 'on';
        mainSettings.myTeamPageOptions.allowPlayerAdd = allowPlayerAdd === 'on';
        mainSettings.myTeamPageOptions.allowCertificateDownload = allowCertificateDownload === 'on';
        const beerEnabled = !mainSettings.beerRankingOptions || mainSettings.beerRankingOptions.enabled !== false;
        // Bei deaktiviertem Bier-Ranking ist die Checkbox gesperrt und wird nicht gesendet -> bisherigen Wert behalten
        if (beerEnabled) {
            mainSettings.myTeamPageOptions.showBeerRanking = showBeerRanking === 'on';
        }

        // Save the updated MainSettings
        await mainSettings.save();
        
        // Invalidate cache after saving
        if (global.invalidateMainSettingsCache) {
            global.invalidateMainSettingsCache();
        }

        // Redirect to the main settings page
        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error updating MyTeam Settings:', err);
        res.status(500).send('Internal Server Error');
    }
});
// POST route to handle Beer Ranking Settings
router.post('/beerRankingSettings', async (req, res) => {
    try {
        const { beerRankingEnabled, beerRankingFrozen } = req.body;

        let mainSettings = await MainSettings.findOne({});
        if (!mainSettings) {
            mainSettings = createDefaultMainSettings();
        }

        const enabled = beerRankingEnabled === 'on';
        mainSettings.beerRankingOptions = {
            enabled,
            frozen: enabled && beerRankingFrozen === 'on'
        };

        await mainSettings.save();

        if (global.invalidateMainSettingsCache) {
            global.invalidateMainSettingsCache();
        }
        if (global.io) {
            global.io.emit('beerRankingStateChanged');
        }

        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error updating Beer Ranking Settings:', err);
        res.status(500).send('Internal Server Error');
    }
});
// POST route to reset general counters /mainSettings/resetCounters
router.post('/resetCounters', async (req, res) => {
    try {

        const mainSettings = await MainSettings.findOne({});

        // Find and update general counters to reset them to zero
        const updatedCounters = await genCounters.findOneAndUpdate({}, {
            allGoals: 0,
            gamesPlayed: 0,
            goalSektCounter: mainSettings.goalsforSekt,
            wonSektBottles: 0,
            // Add other fields and their reset values if needed
        }, { returnDocument: 'after' });

        // Redirect to the main settings page after resetting counters
        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error resetting counters:', err);
        res.status(500).send('Internal Server Error');
    }
});

// GET route to reset visitor counters /mainSettings/resetVisitorCounters
router.post('/resetVisitorCounters', async (req, res) => {
    try {
        let generalCounters = await genCounters.findOne({});
        if (!generalCounters) {
            generalCounters = new genCounters({
                allGoals: 0,
                gamesPlayed: 0,
                goalSektCounter: 0,
                wonSektBottles: 0,
                totalPageViews: 0,
                uniqueVisitors: 0
            });
        }

        // Reset visitor counters
        generalCounters.totalPageViews = 0;
        generalCounters.uniqueVisitors = 0;
        
        await generalCounters.save();
        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error resetting visitor counters:', err);
        res.status(500).send('Internal Server Error');
    }
});

// Route to add a new group
router.post('/addGroups', async (req, res) => {
    try {
        const { nGroups } = req.body;
        let mainSettings = await MainSettings.findOne({});
        if (!mainSettings) {
            mainSettings = createDefaultMainSettings();
        }
        // store nGroups in the main settings named as capital letters
        mainSettings.groups = [...mainSettings.groups, ...Array.from({ length: nGroups }, (_, i) => String.fromCharCode(65 + i))];
        await mainSettings.save();
        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error adding group:', err);
        res.status(500).send('Internal Server Error');
    }
});

// Route to delete a group
router.post('/deleteGroup', async (req, res) => {
    try {
        const { groupName } = req.body;
        let mainSettings = await MainSettings.findOne({});
        if (mainSettings) {
            mainSettings.groups = mainSettings.groups.filter(group => group !== groupName);
            await mainSettings.save();
        }
        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error deleting group:', err);
        res.status(500).send('Internal Server Error');
    }
});


// Route to cleanup unused team files
router.post('/cleanupTeamFiles', async (req, res) => {
    try {
        const Team = mongoose.model('Team');
        const teams = await Team.find({});
        
        // Directories to clean
        const teamPicturesDir = path.join(__dirname, '../../public/teampictures');
        const teamLogosDir = path.join(__dirname, '../../public/teamlogos');
        
        let deletedFiles = [];
        let totalFiles = 0;
        
        // Helper function to get used filenames from teams
        const getUsedFiles = (teams) => {
            const usedFiles = new Set();
            teams.forEach(team => {
                // Add team image filename if exists
                if (team.imagePath) {
                    const filename = path.basename(team.imagePath);
                    usedFiles.add(filename);
                }
                // Add team logo filename if exists
                if (team.logo && team.logo.path) {
                    const filename = path.basename(team.logo.path);
                    usedFiles.add(filename);
                }
            });
            return usedFiles;
        };
        
        const usedFiles = getUsedFiles(teams);
        
        // Helper function to check if directory exists
        const directoryExists = async (dir) => {
            try {
                await fs.promises.access(dir);
                return true;
            } catch {
                return false;
            }
        };
        
        // Clean team pictures directory
        if (await directoryExists(teamPicturesDir)) {
            try {
                const files = await fs.promises.readdir(teamPicturesDir);
                totalFiles += files.length;
                
                for (const file of files) {
                    // Skip default files and hidden files
                    if (file.startsWith('.') || file.toLowerCase().includes('default') || file.toLowerCase().includes('placeholder')) {
                        continue;
                    }
                    
                    // If file is not used by any team, delete it
                    if (!usedFiles.has(file)) {
                        const filePath = path.join(teamPicturesDir, file);
                        try {
                            await fs.promises.unlink(filePath);
                            deletedFiles.push(`teampictures/${file}`);
                        } catch (err) {
                            console.error(`Error deleting file ${filePath}:`, err);
                        }
                    }
                }
            } catch (err) {
                console.error(`Error reading team pictures directory:`, err);
            }
        }
        
        // Clean team logos directory
        if (await directoryExists(teamLogosDir)) {
            try {
                const files = await fs.promises.readdir(teamLogosDir);
                totalFiles += files.length;
                
                for (const file of files) {
                    // Skip default files and hidden files
                    if (file.startsWith('.') || file.toLowerCase().includes('default') || file.toLowerCase().includes('placeholder')) {
                        continue;
                    }
                    
                    // If file is not used by any team, delete it
                    if (!usedFiles.has(file)) {
                        const filePath = path.join(teamLogosDir, file);
                        try {
                            await fs.promises.unlink(filePath);
                            deletedFiles.push(`teamlogos/${file}`);
                        } catch (err) {
                            console.error(`Error deleting file ${filePath}:`, err);
                        }
                    }
                }
            } catch (err) {
                console.error(`Error reading team logos directory:`, err);
            }
        }
        
        console.log(`Team files cleanup completed:`);
        console.log(`- Total files checked: ${totalFiles}`);
        console.log(`- Files deleted: ${deletedFiles.length}`);
        console.log(`- Deleted files:`, deletedFiles);
        
        // Redirect back with success message
        res.redirect('/mainSettings?cleanup=success&deleted=' + deletedFiles.length);
        
    } catch (err) {
        console.error('Error cleaning up team files:', err);
        res.redirect('/mainSettings?cleanup=error');
    }
});

async function checkForMainSettings() {
    try {
        // Check if mongoose is connected
        if (mongoose.connection.readyState !== 1) {
            console.log('Waiting for database connection...');
            await new Promise((resolve, reject) => {
                if (mongoose.connection.readyState === 1) {
                    resolve();
                } else {
                    mongoose.connection.once('connected', resolve);
                    mongoose.connection.once('error', reject);
                    // Set a timeout for connection waiting
                    setTimeout(() => reject(new Error('Database connection timeout')), 15000);
                }
            });
        }

        let mainSettings = await MainSettings.findOne({}).maxTimeMS(15000); // Use maxTimeMS instead of timeout
        if (!mainSettings) {
            const newMainSettings = createDefaultMainSettings();
            await newMainSettings.save();
            console.log('\x1b[32m%s\x1b[0m', 'MainSettings created !');
        } else {
            // Check for missing fields and add them if necessary
            const defaultSettings = createDefaultMainSettings().toObject();
            let updated = false;

            for (const key in defaultSettings) {
                if (defaultSettings.hasOwnProperty(key) && !mainSettings[key]) {
                    mainSettings[key] = defaultSettings[key];
                    updated = true;
                }
            }

            if (updated) {
                await mainSettings.save();
                console.log('\x1b[32m%s\x1b[0m', 'MainSettings updated with missing fields!');
            } else {
                console.log('MainSettings exist and are up to date!');
            }
        }
    } catch (err) {
        if (err.name === 'MongooseError' && err.message.includes('buffering timed out')) {
            console.error('\x1b[31m%s\x1b[0m', 'Database connection timeout. Please check if MongoDB is running and accessible.');
        } else if (err.message === 'Database connection timeout') {
            console.error('\x1b[31m%s\x1b[0m', 'Could not establish database connection within 15 seconds.');
        } else {
            console.error('\x1b[31m%s\x1b[0m', 'Error checking for MainSettings:', err.message);
        }
        console.log('\x1b[33m%s\x1b[0m', 'Skipping MainSettings initialization due to database issues.');
    }
}

const multer = require('multer');

// ---- Advertising images management (public/images/carousel) ----
const adsDir = path.join(__dirname, '../../public/images/carousel');
const adExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.svg'];
const adUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => { fs.mkdirSync(adsDir, { recursive: true }); cb(null, adsDir); },
        filename: (req, file, cb) => {
            const safe = path.basename(file.originalname).replace(/[^\w.\-äöüÄÖÜß]/g, '_');
            cb(null, fs.existsSync(path.join(adsDir, safe)) ? `${Date.now()}_${safe}` : safe);
        }
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => cb(null, adExtensions.includes(path.extname(file.originalname).toLowerCase()))
});

router.get('/ads', (req, res) => {
    const images = fs.existsSync(adsDir)
        ? fs.readdirSync(adsDir).filter(f => adExtensions.includes(path.extname(f).toLowerCase()))
        : [];
    res.render('layouts/manageAds', { images });
});

router.post('/ads/upload', adUpload.array('adImages', 20), (req, res) => {
    res.redirect('/mainSettings/ads');
});

router.post('/ads/delete', (req, res) => {
    const file = path.basename(req.body.filename || '');
    const full = path.join(adsDir, file);
    if (file && adExtensions.includes(path.extname(file).toLowerCase()) && fs.existsSync(full)) {
        fs.unlinkSync(full);
    }
    res.redirect('/mainSettings/ads');
});

// ---- Sound settings (stored as src/static/sounds/<name>.mp3) ----
const soundUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => cb(null, path.extname(file.originalname).toLowerCase() === '.mp3')
});

router.post('/sounds/upload/:type', (req, res, next) => {
    soundUpload.single('soundFile')(req, res, err => {
        if (err) {
            console.error('Error uploading sound:', err);
            return res.redirect('/mainSettings?soundError=1#sounds');
        }
        next();
    });
}, (req, res) => {
    const name = soundNames[req.params.type];
    if (!name || !req.file) {
        return res.redirect('/mainSettings?soundError=1#sounds');
    }
    fs.mkdirSync(soundsDir, { recursive: true });
    fs.writeFileSync(path.join(soundsDir, `${name}.mp3`), req.file.buffer);
    res.redirect('/mainSettings?soundSaved=1#sounds');
});

router.post('/sounds/toggle/:type', express.json(), async (req, res) => {
    if (!soundNames[req.params.type]) return res.status(400).json({ ok: false });
    try {
        const mainSettings = (await MainSettings.findOne({})) || createDefaultMainSettings();
        mainSettings.soundOptions[req.params.type] = req.body.enabled === true;
        await mainSettings.save();
        res.json({ ok: true });
    } catch (err) {
        console.error('Error updating sound settings:', err);
        res.status(500).json({ ok: false });
    }
});

router.get('/sounds/download/:type', (req, res) => {
    const name = soundNames[req.params.type];
    const file = name && path.join(soundsDir, `${name}.mp3`);
    if (!file || !fs.existsSync(file)) {
        return res.status(404).send('Kein Sound hochgeladen');
    }
    res.download(file, `${name}.mp3`);
});

router.post('/sounds/delete/:type', (req, res) => {
    const name = soundNames[req.params.type];
    const file = name && path.join(soundsDir, `${name}.mp3`);
    if (file && fs.existsSync(file)) fs.unlinkSync(file);
    res.redirect('/mainSettings#sounds');
});

// Exposes which sounds exist so the settings page can show their state
router.get('/sounds/status', (req, res) => {
    const status = {};
    for (const [type, name] of Object.entries(soundNames)) {
        status[type] = fs.existsSync(path.join(soundsDir, `${name}.mp3`));
    }
    res.json(status);
});

const designTemplateUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const extension = path.extname(file.originalname).toLowerCase();
        cb(null, extension === '.html' || extension === '.pptx');
    }
});

const templateMediaUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 15 * 1024 * 1024 },
    fileFilter: (req, file, cb) => cb(null, mediaExtensions.has(path.extname(file.originalname).toLowerCase()))
});

function nextAvailableTemplateName(originalName) {
    const originalBaseName = path.basename(originalName.replace(/\\/g, '/'));
    const originalExtension = path.extname(originalBaseName);
    const extension = originalExtension.toLowerCase();
    const baseName = path.basename(originalBaseName, originalExtension)
        .replace(/[^\w.\-äöüÄÖÜß]/g, '_')
        .slice(0, 100) || 'vorlage';
    let filename = `${Date.now()}_${baseName}${extension}`;
    while (fs.existsSync(path.join(templatesDir, filename))) {
        filename = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${baseName}${extension}`;
    }
    return filename;
}

router.post('/design-templates/select', async (req, res) => {
    try {
        const hasCertificateTemplate = Object.prototype.hasOwnProperty.call(req.body, 'certificateTemplate');
        const hasPresentationTemplate = Object.prototype.hasOwnProperty.call(req.body, 'presentationTemplate');
        if (!hasCertificateTemplate && !hasPresentationTemplate) {
            return res.redirect('/mainSettings?templateError=1#templates');
        }
        if (hasCertificateTemplate) resolveTemplatePath(req.body.certificateTemplate, 'certificate');
        if (hasPresentationTemplate) resolveTemplatePath(req.body.presentationTemplate, 'presentation');

        let mainSettings = await MainSettings.findOne({});
        if (!mainSettings) mainSettings = createDefaultMainSettings();
        if (hasCertificateTemplate) mainSettings.certificateTemplate = req.body.certificateTemplate;
        if (hasPresentationTemplate) mainSettings.presentationTemplate = req.body.presentationTemplate;
        await mainSettings.save();
        if (global.invalidateMainSettingsCache) global.invalidateMainSettingsCache();
        res.redirect('/mainSettings?templateSaved=1#templates');
    } catch (error) {
        if (error instanceof TypeError || error.message.includes('nicht gefunden')) {
            return res.redirect('/mainSettings?templateError=1#templates');
        }
        console.error('Aktive Urkunden- oder Präsentationsvorlage konnte nicht gespeichert werden:', error);
        res.status(500).send('Die aktive Vorlage konnte nicht gespeichert werden.');
    }
});

router.post('/design-templates/upload', (req, res, next) => {
    designTemplateUpload.single('templateFile')(req, res, error => {
        if (error) {
            console.error('Vorlage konnte nicht hochgeladen werden:', error);
            return res.redirect('/mainSettings?templateError=1#templates');
        }
        next();
    });
}, (req, res) => {
    const kind = req.body.kind;
    const extension = req.file && path.extname(req.file.originalname).toLowerCase();
    const expectedExtension = kind === 'certificate' ? '.html' : kind === 'presentation' ? '.pptx' : null;
    if (!req.file || !expectedExtension || extension !== expectedExtension) {
        return res.redirect('/mainSettings?templateError=1#templates');
    }

    try {
        fs.mkdirSync(templatesDir, { recursive: true });
        const filename = nextAvailableTemplateName(req.file.originalname);
        fs.writeFileSync(path.join(templatesDir, filename), req.file.buffer, { flag: 'wx' });
        res.redirect('/mainSettings?templateSaved=1#templates');
    } catch (error) {
        console.error('Vorlage konnte nicht gespeichert werden:', error);
        res.status(500).send('Die Vorlage konnte nicht gespeichert werden.');
    }
});

router.get('/design-templates/download/:filename', (req, res) => {
    try {
        const kind = path.extname(req.params.filename).toLowerCase() === '.html' ? 'certificate' : 'presentation';
        const filePath = resolveTemplatePath(req.params.filename, kind);
        res.download(filePath, req.params.filename);
    } catch (error) {
        res.status(error instanceof TypeError ? 400 : 404).send('Vorlage nicht gefunden.');
    }
});

router.post('/template-media/upload', (req, res, next) => {
    templateMediaUpload.single('mediaFile')(req, res, error => {
        if (error) {
            console.error('Vorlagenmedium konnte nicht hochgeladen werden:', error);
            return res.redirect('/mainSettings?templateError=1#templates');
        }
        next();
    });
}, (req, res) => {
    if (!req.file) return res.redirect('/mainSettings?templateError=1#templates');
    try {
        fs.mkdirSync(templatesDir, { recursive: true });
        const filename = nextAvailableTemplateName(req.file.originalname);
        fs.writeFileSync(path.join(templatesDir, filename), req.file.buffer, { flag: 'wx' });
        res.redirect('/mainSettings?templateSaved=1#templates');
    } catch (error) {
        console.error('Vorlagenmedium konnte nicht gespeichert werden:', error);
        res.status(500).send('Das Vorlagenmedium konnte nicht gespeichert werden.');
    }
});

router.get('/template-media/download/:filename', (req, res) => {
    try {
        const filePath = resolveMediaPath(req.params.filename);
        res.download(filePath, req.params.filename);
    } catch (error) {
        res.status(error instanceof TypeError ? 400 : 404).send('Medium nicht gefunden.');
    }
});

router.post('/template-media/delete', (req, res) => {
    try {
        fs.unlinkSync(resolveMediaPath(req.body.filename));
        res.redirect('/mainSettings?templateSaved=1#templates');
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).send('Ungültiger Medienname.');
        if (error.code === 'ENOENT' || error.message.includes('nicht gefunden')) {
            return res.status(404).send('Medium nicht gefunden.');
        }
        console.error('Vorlagenmedium konnte nicht gelöscht werden:', error);
        res.status(500).send('Das Vorlagenmedium konnte nicht gelöscht werden.');
    }
});

module.exports = {
    router,
    checkForMainSettings 
};