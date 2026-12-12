const express = require("express");
var router = express.Router();
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const Team = mongoose.model('Team');
const Game = mongoose.model('Game');
const Player = mongoose.model('Player');
const MainSettings = mongoose.model('MainSettings');
const { commonMiddleware, authorizeRoles } = require('../middleware/auth');
const { getRank, updateFinalRanks } = require('../models/Team');
const { gameWinner } = require('../services/penaltyShootout');
const printerSocket = require('../services/receiptPrinterSocket');
const { createTeamReceiptJob } = require('../services/teamReceiptJobs');
const ReceiptPrinterJob = mongoose.model('ReceiptPrinterJob');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

// Return team logo data for MyTeam users (no auth required) - MUST BE BEFORE commonMiddleware
router.get("/:id/logoData", async (req, res) => {
  try {
    const team = await Team.findById(req.params.id).exec();

    if (team) {
      const logoData = {
        success: true,
        logo: team.logo || {
          position: { x: 0.5, y: 0.5 },
          scale: 0.5,
          backgroundColor: '#f8f9fa'
        }
      };
      res.status(200).json(logoData);
    } else {
      res.status(404).json({ success: false, error: "Team not found" });
    }
  } catch (err) {
    console.log("Error loading logo data: " + err);
    res.status(500).json({ success: false, error: "Internal Server Error" });
  }
});

commonMiddleware(router, ['admin']); // Only admins have access to the team management page

// Generate unique access code for teams
async function generateUniqueAccessCode() {
  const codeLength = 6; // Length of the access code
  const chars = 'ABCDEFGHJKLMNOPQRSTUVWXYZ0123456789'; // Characters to use in the code (no I to avoid confusion with 1 and L)
  let accessCode;
  let isUnique = false;

  while (!isUnique) {
    // Generate random alphanumeric code with guaranteed length
    accessCode = '';
    for (let i = 0; i < codeLength; i++) {
      const randomIndex = Math.floor(Math.random() * chars.length);
      accessCode += chars[randomIndex];
    }
    // Check if code already exists
    const existingTeam = await Team.findOne({ accessCode: accessCode });
    if (!existingTeam) {
      isUnique = true;
    }
  }
  
  return accessCode;
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, "public/teampictures/");
  },
  filename: function (req, file, cb) {
    cb(null, req.body._id + path.extname(file.originalname));
  },
});

const logoStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, "public/teamlogos/");
  },
  filename: function (req, file, cb) {
    cb(null, req.body._id + "_logo" + path.extname(file.originalname));
  },
});

// Nur Bilddateien, max. 10 MB. Kein SVG/HTML: die Dateien werden direkt aus /public ausgeliefert.
const imageUploadOptions = {
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /\.(png|jpe?g|gif|webp)$/i.test(file.originalname)),
};
const upload = multer({ storage: storage, ...imageUploadOptions });
const uploadLogo = multer({ storage: logoStorage, ...imageUploadOptions });

router.post("/uploadImage", upload.single("teamImage"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).send("Bitte eine Bilddatei (PNG, JPG, GIF, WebP) bis 10 MB hochladen.");
    const team = await Team.findById(req.body._id).exec();
    if (team) {
      team.imagePath = "/teampictures/" + req.file.filename;
      await team.save();
      console.log("Image uploaded successfully:", req.file.filename);
      res.redirect("/team/details/" + req.body._id);
    } else {
      console.log("Team not found for ID:", req.body._id);
      res.status(404).send("Team not found");
    }
  } catch (err) {
    console.log("Error during image upload:", err);
    res.status(500).send("Internal Server Error");
  }
});

router.post("/uploadLogo", uploadLogo.single("teamLogo"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).send("Bitte eine Bilddatei (PNG, JPG, GIF, WebP) bis 10 MB hochladen.");
    const team = await Team.findById(req.body._id).exec();
    if (team) {
      if (!team.logo) {
        team.logo = {
          position: { x: 0.5, y: 0.5 },
          scale: 1,
          backgroundColor: '#f8f9fa'
        };
      }
      team.logo.path = "/teamlogos/" + req.file.filename;
      await team.save();
      console.log("Logo uploaded successfully:", req.file.filename);
      res.redirect("/team/details/" + req.body._id);
    } else {
      console.log("Team not found for ID:", req.body._id);
      res.status(404).send("Team not found");
    }
  } catch (err) {
    console.log("Error during logo upload:", err);
    res.status(500).send("Internal Server Error");
  }
});

async function deleteImage(team) {
  if (team && team.imagePath) {
    const imagePath = path.join(__dirname, '../../public', team.imagePath);
    return new Promise((resolve, reject) => {
      fs.unlink(imagePath, async (err) => {
        if (err) {
          console.log('Error deleting image:', err);
          reject(err);
        } else {
          team.imagePath = null;
          await team.save();
          console.log('Image deleted successfully');
          resolve();
        }
      });
    });
  }
}

async function deleteLogo(team) {
  if (team && team.logo && team.logo.path) {
    const logoPath = path.join(__dirname, '../../public', team.logo.path);
    return new Promise((resolve, reject) => {
      fs.unlink(logoPath, async (err) => {
        if (err) {
          console.log('Error deleting logo:', err);
          reject(err);
        } else {
          team.logo.path = '/teamlogos/default_logo.png';
          //reset logo settings to normalized defaults
          team.logo.position = { x: 0.5, y: 0.5 };
          team.logo.scale = 0.5;
          team.logo.backgroundColor = '#f8f9fa';
          await team.save();
          console.log('Logo deleted successfully with normalized defaults');
          resolve();
        }
      });
    });
  }
}

router.post('/deleteImage', async (req, res) => {
  try {
    console.log('Deleting image for team ID:', req.body._id);
    const team = await Team.findById(req.body._id).exec();
    if (team) {
      await deleteImage(team);
      res.redirect('/team/details/' + req.body._id);
    } else {
      console.log('Team or image not found for ID:', req.body._id);
      res.status(404).send('Team or image not found');
    }
  } catch (err) {
    console.log('Error during image deletion:', err);
    res.status(500).send('Internal Server Error');
  }
});

router.post('/deleteLogo', async (req, res) => {
  try {
    console.log('Deleting logo for team ID:', req.body._id);
    const team = await Team.findById(req.body._id).exec();
    if (team) {
      await deleteLogo(team);
      res.redirect('/team/details/' + req.body._id);
    } else {
      console.log('Team or logo not found for ID:', req.body._id);
      res.status(404).send('Team or logo not found');
    }
  } catch (err) {
    console.log('Error during logo deletion:', err);
    res.status(500).send('Internal Server Error');
  }
});

router.post('/saveLogoPosition', async (req, res) => {
  try {
    const { teamId, x, y, scale, backgroundColor } = req.body;

    // Inline Validierung für normalisierte Positionswerte
    if (typeof x !== 'number' || x < 0 || x > 1) {
      return res.status(400).json({ success: false, message: 'X-Position muss zwischen 0 und 1 liegen' });
    }
    if (typeof y !== 'number' || y < 0 || y > 1) {
      return res.status(400).json({ success: false, message: 'Y-Position muss zwischen 0 und 1 liegen' });
    }

    console.log('Saving normalized logo settings for team ID:', teamId, 'Position:', x, y, 'Scale:', scale, 'Background:', backgroundColor);

    const team = await Team.findById(teamId).exec();
    if (team) {
      if (!team.logo) {
        team.logo = {};
      }

      // Speichere normalisierte Werte direkt
      team.logo.position = { x: x, y: y };
      team.logo.scale = scale;
      if (backgroundColor) {
        team.logo.backgroundColor = backgroundColor;
      }

      await team.save();
      console.log('Normalized logo settings saved successfully');
      res.json({ success: true });
    } else {
      console.log('Team not found for ID:', teamId);
      res.status(404).json({ success: false, message: 'Team not found' });
    }
  } catch (err) {
    console.log('Error during logo settings save:', err);
    res.status(500).json({ success: false, message: 'Internal Server Error' });
  }
});

router.post("/print-receipts", async (req, res) => {
  const { teamId, kind, origin } = req.body || {};
  if ((kind !== 'name' && kind !== 'accessCode') ||
      typeof teamId !== 'string' ||
      (teamId !== 'all' && !/^[0-9a-f]{24}$/i.test(teamId)) ||
      (kind === 'accessCode' && teamId === 'all')) {
    return res.status(400).json({ error: 'Bitte eine gültige Druckart und ein passendes Team auswählen.' });
  }

  try {
    const connection = await printerSocket.getPrinterConnection();
    if (connection.enabled === false) {
      return res.status(403).json({ error: 'Der Bondrucker ist in den Einstellungen deaktiviert.' });
    }
    if (!connection.online) {
      return res.status(409).json({ error: 'Der Bondrucker ist nicht verbunden.' });
    }
    const filter = teamId === 'all' ? {} : { _id: teamId };
    const teams = await Team.find(filter).select('name group accessCode').sort({ group: 1, name: 1, _id: 1 }).lean();
    if (!teams.length) return res.status(404).json({ error: 'Kein passendes Team gefunden.' });

    let jobs;
    try {
      jobs = teams.map(team => createTeamReceiptJob(team, kind, origin));
    } catch (error) {
      if (error instanceof TypeError) return res.status(400).json({ error: error.message });
      throw error;
    }
    await ReceiptPrinterJob.insertMany(jobs);
    printerSocket.dispatch();
    res.status(201).json({ count: jobs.length });
  } catch (error) {
    console.error('Team-Bons konnten nicht erstellt werden:', error.name, typeof error.code === 'number' ? error.code : '');
    res.status(500).json({ error: 'Team-Bons konnten nicht erstellt werden. Bitte vor einem erneuten Versuch den Druckverlauf prüfen.' });
  }
});

router.get("/list", async (req, res) => {
  try {
    // Update final placements based on completed placement games
    await updateFinalRanks();

    const Teams = await Team.find({});
    const mainSettings = await MainSettings.findOne({});
    const groups = mainSettings ? mainSettings.groups : [];

    await Promise.all(Teams.map(async team => {
      team.index = Teams.indexOf(team) + 1;
      team.goalsDifference = team.goals[0] - team.goals[1];
      team.goalsDifferenceGroupStage = team.goalsGroupStage[0] - team.goalsGroupStage[1];
      team.rank = team.finalPlacement;
    }));

    res.render("layouts/teamlist", {
      list: Teams,
      groups: groups,
      receiptPrinterEnabled: !mainSettings || mainSettings.receiptPrinterEnabled !== false,
    });
  } catch (err) {
    console.log("Error in retrieval: " + err);
  }
});

router.post("/add", async (req, res) => {
  try {
    const { name, group, newGroup } = req.body;
    let teamGroup = group === "Neu" ? newGroup : group;
    if (!teamGroup || teamGroup === "__none__") teamGroup = "";

    // Generate unique access code
    const accessCode = await generateUniqueAccessCode();
    const accessCodeHash = await bcrypt.hash(accessCode, 10);

    const team = new Team({
      name: name,
      group: teamGroup,
      gamesPlayed: 0,
      gamesWon: 0,
      gamesLost: 0,
      gamesDraw: 0,
      goals: [0, 0],
      goalsGroupStage: [0, 0],
      sektWon: 0,
      points_Group_Stage: 0,
      points_General: 0,
      gamesPlayed_Group_Stage: 0,
      accessCode: accessCode,
      accessCodeHash: accessCodeHash,
    });

    await team.save();
    res.redirect("/team/list");
  } catch (err) {
    console.log("Error during insert: " + err);
    res.status(500).send("Internal Server Error");
  }
});

router.post("/assignGroup", async (req, res) => {
  try {
    const { teamId, group } = req.body;
    const mainSettings = await MainSettings.findOne({});
    const groups = mainSettings ? mainSettings.groups : [];
    if (!teamId || !groups.includes(group)) {
      return res.status(400).send("Ungültiges Team oder ungültige Gruppe");
    }
    await Team.findByIdAndUpdate(teamId, { group: group });
    res.redirect("/team/list");
  } catch (err) {
    console.log("Error during group assignment: " + err);
    res.status(500).send("Internal Server Error");
  }
});

async function createMultipleTeams(req, res, groupMode) {
  try {
    const mainSettings = await MainSettings.findOne({});
    const groups = mainSettings ? mainSettings.groups : [];

    if (groupMode !== "none" && groups.length === 0) {
      return res.status(400).send("Keine Gruppen in den MainSettings gefunden. Bitte fügen Sie Gruppen hinzu und versuchen Sie es erneut.");
    }

    const teams = [];
    const teamCount = 16;

    for (let i = 1; i <= teamCount; i++) {
      const accessCode = await generateUniqueAccessCode();
      const accessCodeHash = await bcrypt.hash(accessCode, 10);
      const groupIndex = groupMode === "none" ? null : Math.floor((i - 1) / 4) % groups.length;
      
      teams.push({
        name: `Team ${i}`,
        group: groupMode === "none" ? "" : groups[groupIndex],
        gamesPlayed: 0,
        gamesWon: 0,
        gamesLost: 0,
        gamesDraw: 0,
        goals: [0, 0],
        goalsGroupStage: [0, 0],
        sektWon: 0,
        points_Group_Stage: 0,
        points_General: 0,
        gamesPlayed_Group_Stage: 0,
        accessCode: accessCode,
        accessCodeHash: accessCodeHash,
      });
    }
    await Team.insertMany(teams);
    res.redirect("/team/list");
  } catch (err) {
    console.log("Error during multiple team creation: " + err);
    res.status(500).send("Internal Server Error");
  }
}

router.post("/createMultiple", async (req, res) => {
  const groupMode = req.body?.groupMode || req.query.groupMode;
  await createMultipleTeams(req, res, groupMode === "none" ? "none" : "groups");
});

router.get("/grouplist", async (req, res) => {
  try {
    const teamsByGroup = await getTeamsByGroup();

    // Sort groups by alphabetical order
    teamsByGroup.sort((a, b) => {
      return a.groupName.localeCompare(b.groupName);
    });

    res.render("layouts/grouplist", {
      teamsByGroup,
    });
  } catch (err) {
    console.log("Error in retrieval: " + err);
  }
});

function getTeamsByGroup() {
  return new Promise(async (resolve, reject) => {
    try {
      const teamsByGroup = await Team.aggregate([
        {
          $group: {
            _id: "$group",
            teams: {
              $push: {
                _id: "$_id",
                name: "$name",
                group: "$group",
                rank: { $literal: null }, // Placeholder for rank
                gamesPlayed: "$gamesPlayed",
                gamesPlayed_Group_Stage: "$gamesPlayed_Group_Stage",
                points_General: "$points_General",
                points_Group_Stage: "$points_Group_Stage",
                goalsDifference: {
                  $subtract: [
                    { $arrayElemAt: ["$goals", 0] },
                    { $arrayElemAt: ["$goals", 1] },
                  ],
                },
                goalsDifferenceGroupStage: {
                  $subtract: [
                    { $arrayElemAt: ["$goalsGroupStage", 0] },
                    { $arrayElemAt: ["$goalsGroupStage", 1] },
                  ],
                },
                goals: "$goals", // [goalsFor, goalsAgainst],
                goalsGroupStage: "$goalsGroupStage",
              },
            },
          },
        },
        {
          $project: {
            groupName: "$_id",
            teams: 1,
            _id: 0,
          },
        },
        {
          $sort: {
            groupName: 1, // Sort the groups by name
          },
        },
      ]);

      for (const group of teamsByGroup) {
        for (const team of group.teams) {
          team.rank = await getRank(team, true); // Get rank within the group
        }

        // Sort teams within the group based on rank
        group.teams.sort((a, b) => a.rank - b.rank);
      }

      // Sort groups based on the first team's rank in each group
      teamsByGroup.sort((a, b) => {
        if (a.teams.length > 0 && b.teams.length > 0) {
          return a.teams[0].rank - b.teams[0].rank;
        }
        return 0;
      });

      //Sort the Groups by Group Name
      teamsByGroup.sort((a, b) => {
        return a.groupName.localeCompare(b.groupName);
      });
      resolve(teamsByGroup);
    } catch (err) {
      reject(err);
    }
  });
}






router.post('/clearTeamCounters', authorizeRoles('admin'), async (req, res) => {   //Clear Team Counters only for Admins
  try {
    const teams = await Team.find({}).exec();
    teams.forEach(async team => {
      team.gamesPlayed = 0;
      team.gamesWon = 0;
      team.gamesLost = 0;
      team.gamesDraw = 0;
      team.goals = [0, 0];
      team.goalsGroupStage = [0, 0];
      team.sektWon = 0;
      team.points_Group_Stage = 0;
      team.points_General = 0;
      team.gamesPlayed_Group_Stage = 0;
      team.finalPlacement = null;
      await team.save();
    });
    res.redirect('/team/list');
  } catch (err) {
    console.log('Error in deletion: ' + err);
    res.status(500).send('Internal Server Error');
  }
});


router.post('/delete/:id', authorizeRoles('admin'), async (req, res) => {   //Delete Team only for Admins
  try {
    const team = await Team.findById(req.params.id).exec();
    if (team) {
      await deleteImage(team); // Delete image before deleting team
      await Team.findByIdAndDelete(req.params.id).exec();
      res.redirect('/team/list');
    } else {
      res.status(404).send('Team not found');
    }
  } catch (err) {
    console.log('Error in deletion: ' + err);
    res.status(500).send('Internal Server Error');
  }
});

router.post("/deleteAll", authorizeRoles('admin'), async (req, res) => {
  try {
    const teams = await Team.find({});
    for (const team of teams) {
      await deleteImage(team);
    }
    await Team.deleteMany({});
    res.redirect("/team/list");
  } catch (err) {
    console.log("Error during deleting all teams: " + err);
    res.status(500).send("Internal Server Error");
  }
});

// Download all team names and access codes as CSV (grouped by group)
router.get("/downloadAccessCodesCSV", authorizeRoles('admin'), async (req, res) => {
  try {
    const teams = await Team.find({}).sort({ group: 1, name: 1 }).exec();
    
    let csvContent = "Index;Gruppe;Teamname;Zugangscode\n";
    
    teams.forEach((team, index) => {
      const nr = index + 1;
      const group = team.group || 'Keine Gruppe';
      const name = (team.name || 'Unbenannt').replace(/;/g, ','); // Replace semicolons to avoid CSV issues
      const code = team.accessCode || '-';
      
      csvContent += `${nr};${group};${name};${code}\n`;
    });
    
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="team_zugangscodes.csv"');
    res.send('\uFEFF' + csvContent); // BOM for proper Excel encoding
  } catch (err) {
    console.log("Error during downloading access codes CSV: " + err);
    res.status(500).send("Internal Server Error");
  }
});

// Download the team list as CSV, optionally including final placements
router.get("/downloadTeamListCSV", authorizeRoles('admin'), async (req, res) => {
  try {
    const withRanks = req.query.withRanks === "1";
    if (withRanks) await updateFinalRanks();

    const teams = await Team.find({}).exec();
    const hasRank = t => t.finalPlacement !== null && t.finalPlacement !== undefined;
    const cleanCell = v => String(v ?? '').replace(/[;\r\n]+/g, ' ');

    if (withRanks) {
      teams.sort((a, b) => (hasRank(a) ? a.finalPlacement : Infinity) - (hasRank(b) ? b.finalPlacement : Infinity)
        || (a.name || '').localeCompare(b.name || ''));
    } else {
      teams.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    }

    let csvContent = withRanks ? "Platzierung;Teamname;Gruppe\n" : "Teamname;Gruppe\n";
    teams.forEach(team => {
      const name = cleanCell(team.name || 'Unbenannt');
      const group = cleanCell(team.group || 'Keine Gruppe');
      csvContent += withRanks
        ? `${hasRank(team) ? team.finalPlacement : '-'};${name};${group}\n`
        : `${name};${group}\n`;
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${withRanks ? 'teamliste_mit_platzierungen.csv' : 'teamliste.csv'}"`);
    res.send('\uFEFF' + csvContent); // BOM for proper Excel encoding
  } catch (err) {
    console.log("Error during downloading team list CSV: " + err);
    res.status(500).send("Internal Server Error");
  }
});

// return the team ID based on the id
router.get("/getTeamName/:id", async (req, res) => {
  try {
    if (req.params.isDummy) {
      res.status(200).send(req.params.name);
    } else {
      const team = await Team.findById(req.params.id).exec();

      if (team) {
        res.status(200).send(team.name); // return the team name
      } else {
        res.status(404).send("Team not found");
      }
    }
  } catch (err) {
    console.log("Error: " + err);
    res.status(500).send("Internal Server Error");
  }
});

// return the team logo data as JSON
router.get("/getTeamLogo/:id", async (req, res) => {
  try {
    const team = await Team.findById(req.params.id).exec();

    if (team) {
      const logoData = {
        logo: team.logo || null
      };
      res.status(200).json(logoData);
    } else {
      res.status(404).json({ error: "Team not found" });
    }
  } catch (err) {
    console.log("Error: " + err);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// return the current rank of the team within the group
// the rank is based on the points, goal difference, and goals scored (in this order)
router.get("/getTeamRank/:id", async (req, res) => {
  try {
    const team = await Team.findById(req.params.id).exec();

    if (team) {
      res.status(200).send({ rank: await getRank(team) });
    } else {
      res.status(404).send("Team not found");
    }
  } catch (err) {
    console.log("Error: " + err);
    res.status(500).send("Internal Server Error");
  }
});

router.get("/details/:id", async (req, res) => {
  try {
    const team = await Team.findById(req.params.id).exec();
    if (team) {
      const players = await Player.find({ team: team._id }).exec();
      const goals = await getGoalsForTeam(team._id);
      const upcomingGames = await getUpcomingGamesForTeam(team._id);
      const pastGames = await getPastGamesForTeam(team._id);
      const groupRank = await getRank(team, true);
      res.render("layouts/teamDetails", {
        viewTitle: "Team Details: " + team.name,
        team: team,
        players: players,
        goals: goals,
        upcomingGames: upcomingGames,
        pastGames: pastGames,
        tournamentRank: team.finalPlacement,
        groupRank: groupRank,
        imagePath: team.imagePath || "/teampictures/default.jpg",
        logoPath: (team.logo && team.logo.path) ? team.logo.path : "/teamlogos/default_logo.png"
      });
    } else {
      res.status(404).send("Team not found");
    }
  } catch (err) {
    console.log("Error: " + err);
    res.status(500).send("Internal Server Error");
  }
});

router.post("/updateName", async (req, res) => {
  try {
    const { _id, name } = req.body;
    const team = await Team.findById(_id).exec();
    if (team) {
      team.name = name;
      await team.save();
      console.log("Team name updated successfully:", name);
      res.redirect("/team/details/" + _id);
    } else {
      console.log("Team not found for ID:", _id);
      res.status(404).send("Team not found");
    }
  } catch (err) {
    console.log("Error during team name update:", err);
    res.status(500).send("Internal Server Error");
  }
});

async function getUpcomingGamesForTeam(teamId) { //return upcoming games for a team requiring the team ID object
  const games = await Game.find({
    opponents: teamId,
    status: { $in: ["Scheduled", "active"] },
  }).exec();
  return Promise.all(
    games.map(async game => {
      const opponents = await Promise.all(
        game.opponents.map(async opponentId => {
          const team = await Team.findById(opponentId).exec();
          return team
            ? { id: team._id, name: team.name }
            : { id: opponentId, name: "Team not found" };
        })
      );
      const opponent = opponents.find(
        opponent => opponent.id.toString() !== teamId.toString()
      );
      return {
        ...game._doc,
        opponent: opponent,
        formattedTime: new Date(game.time).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      };
    })
  );
}

async function getPastGamesForTeam(teamId) {
  const games = await Game.find({ opponents: teamId, status: "Ended" }).exec();
  return Promise.all(
    games.map(async game => {
      const opponents = await Promise.all(
        game.opponents.map(async opponentId => {
          const team = await Team.findById(opponentId).exec();
          return team
            ? { id: team._id, name: team.name }
            : { id: opponentId, name: "Team not found" };
        })
      );
      const opponent = opponents.find(
        opponent => opponent.id.toString() !== teamId.toString()
      );
      
      // Determine winner based on actual team positions
      let winner;
      const shootoutWinner = gameWinner(game);
      if (shootoutWinner === null) {
        winner = { name: "Unentschieden" };
      } else {
        // Find which index the current team is at
        const currentTeamIndex = game.opponents.findIndex(opponentId => 
          opponentId.toString() === teamId.toString()
        );
        // Determine winner based on goals
        if (shootoutWinner === currentTeamIndex) {
          winner = opponents.find(opp => opp.id.toString() === teamId.toString());
          //add the index to the winner object
          winner.index = currentTeamIndex;
        } else {
          winner = opponents.find(opp => opp.id.toString() !== teamId.toString());
          //add the index to the winner object
          winner.index = 1 - currentTeamIndex;
        }
      }      
      return {
        ...game._doc,
        opponent: opponent,
        winner: winner,
        formattedTime: new Date(game.time).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      };
    })
  );
}

async function getGoalsForTeam(teamId) {
  const games = await Game.find({
    "goalsLog.teamIndex": { $exists: true },
  }).exec();
  const goals = [];
  let teamGoalIndex = 0;
  for (const game of games) {
    for (const goal of game.goalsLog) {
      const teamIndex = goal.teamIndex;
      const teamIdFromGame = game.opponents[teamIndex].toString();
      if (teamIdFromGame === teamId.toString()) {
        teamGoalIndex++;
        const player = goal.player
          ? await Player.findById(goal.player).exec()
          : null;
        const opponents = await Promise.all(
          game.opponents.map(async opponentId => {
            const team = await Team.findById(opponentId).exec();
            return team
              ? { id: team._id, name: team.name }
              : { id: opponentId, name: "Team not found" };
          })
        );
        const opponent = opponents.find(
          opponent => opponent.id.toString() !== teamId.toString()
        );
        goals.push({
          ...goal._doc,
          gameDisplayName: game.gameDisplayName,
          gameIndex: game.number,
          opponent: opponent,
          formattedTimestamp: new Date(goal.timestamp).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          }),
          formatedgameTimestamp: new Date(goal.gameTimestamp * 1000)
            .toISOString()
            .slice(14, 19),
          playerName: player ? player.name : "Unbekannt",
          teamGoalIndex: teamGoalIndex,
        });
      }
    }
  }
  // Sort goals by timestamp in descending order
  goals.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  return goals;
}

module.exports = {
  TeamController: router,
  imageUploadOptions,
  getTeamsByGroup,
  getUpcomingGamesForTeam,
  getPastGamesForTeam,
};
