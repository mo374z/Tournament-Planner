const express = require("express");
const yaml = require("js-yaml");
const fs = require("fs");
const path = require("path");

var router = express.Router();
const mongoose = require("mongoose");
const Game = mongoose.model("Game");
const Team = mongoose.model("Team");
const MainSettings = mongoose.model("MainSettings");
const genCounters = mongoose.model("generalCounters");
const socketIo = require("socket.io");
const app = express();

const { updateSocketConfig } = require("../config/socketConfig");
const { updateFinalRanks } = require("../models/Team");

const socketConfig = updateSocketConfig(process.argv.slice(2));

const socketPort = socketConfig.listenSocketPort;
const useHttps = socketConfig.useHttps;

let server;
if (useHttps) {
  const https = require("https");
  const fs = require("fs");
  server = https.createServer(
    {
      key: fs.readFileSync('privkey1.pem'),
      cert: fs.readFileSync('cert1.pem'),
    },
    app
  );
} else {
  const http = require("http");
  server = http.createServer(app);
}

const cors = require("cors");

//Code part to enable the authentication for all the following routes
const jwt = require("jsonwebtoken");
const {
  verifyToken,
  authorizeRoles,
  jwtSecretkey,
} = require("../middleware/auth");
const cookieParser = require("cookie-parser");
router.use(cookieParser());
router.use(verifyToken);

// Middleware für alle Routen außer /live weil dort auch der Beamer Zugriff haben soll
router.use((req, res, next) => {
    if (req.path !== '/live') {
        authorizeRoles('admin')(req, res, next);
    } else {
        next();
    }
});
router.use((req, res, next) => {
  res.locals.username = req.username;
  res.locals.userrole = req.userRole;
  next();
});

const { ScheduleGenerator } = require("./ScheduleGenerator");
const { loadTemplate } = require("../services/tournamentTemplate");
const { phaseMatches, isDummy } = require("../services/tournamentRules");
const { getPendingDecisions } = require("../services/decisions");
const { removeLastGoalfromGameAndPlayer } = require("./ScorerController");
const { summarize, gameWinner } = require("../services/penaltyShootout");

// Start the Websocket server
server.listen(socketPort, () => {
  console.log(
    `${useHttps
      ? "HTTPS"
      : "HTTP"} Websocket server running on port ${socketPort}`
  );
});

// Enable CORS for Socket.IO
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
    credentials: true,
  },
});

// Make io globally available for other controllers
global.io = io;
require('../services/receiptPrinterSocket').initializeReceiptPrinterSocket(io).catch(error => {
  console.error('Receipt-Printer-Socket konnte nicht initialisiert werden:', error);
});

app.use(cors());

let timerInterval = null;
let timer = 0;
let isPaused = true;
let countdownEnded = false;
let gameStartedOnce = false; // false until the timer was started for the first time (start vs. resume sound)

// Extra time ("Nachspielzeit"): counts upwards after the regular countdown reached 0
const extraTime = { enabled: false, started: false, finished: false, seconds: 0 };

// Interruption timer: runs while the game is paused (lives on the server so it survives page reloads)
const pauseState = { current: 0, total: 0, running: false, interval: null };

let infoBannerMessage = ""; // Variable to store the info banner message

// Emits playSound only if the sound type is enabled in the main settings (default: enabled)
async function emitSound(type) {
  try {
    const settings = await MainSettings.findOne({}, "soundOptions").lean();
    if (settings?.soundOptions?.[type] === false) return;
  } catch (err) {
    console.error("Could not read sound settings:", err.message);
  }
  io.emit("playSound", type);
}

function emitExtraState(target = io) {
  target.emit("timerExtraUpdate", {
    pauseCurrent: pauseState.current,
    pauseTotal: pauseState.total,
    pauseRunning: pauseState.running,
    overtimeEnabled: extraTime.enabled,
    overtimeStarted: extraTime.started,
    overtimeFinished: extraTime.finished,
    overtimeSeconds: extraTime.seconds,
  });
}

function emitTimerState(target = io) {
  if (extraTime.started && !extraTime.finished) {
    target.emit("timerUpdate", extraTime.seconds, isPaused, "Overtime", false);
  } else if (timer === 0) {
    target.emit("timerUpdate", timer, isPaused, "Ended", false);
  } else if (isPaused) {
    target.emit("timerUpdate", timer, isPaused, "Paused", false);
  } else {
    target.emit("timerUpdate", timer, isPaused, "Running", timer <= 60);
  }
  emitExtraState(target);
}

function startPauseTimer() {
  if (pauseState.running) return;
  pauseState.running = true;
  pauseState.current = 0;
  pauseState.interval = setInterval(() => {
    pauseState.current++;
    pauseState.total++;
    emitExtraState();
  }, 1000);
  emitExtraState();
}

function stopPauseTimer() {
  clearInterval(pauseState.interval);
  pauseState.interval = null;
  pauseState.running = false;
}

//Timer resolution is 1 second !! (timer variable is in seconds)
function startTimerInterval() {
  clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    if (isPaused) return;
    if (extraTime.started) {
      extraTime.seconds++;
      io.emit("timerUpdate", extraTime.seconds, isPaused, "Overtime", false);
      emitExtraState();
    } else if (timer > 0) {
      timer--;
      if (timer === 0 && extraTime.enabled) {
        extraTime.started = true;
        extraTime.seconds = 0;
        io.emit("timerUpdate", extraTime.seconds, isPaused, "Overtime", false);
        emitExtraState();
      } else {
        io.emit("timerUpdate", timer, isPaused, "Running", timer <= 60);
      }
    } else if (extraTime.enabled) {
      extraTime.started = true;
      extraTime.seconds = 0;
      io.emit("timerUpdate", extraTime.seconds, isPaused, "Overtime", false);
      emitExtraState();
    } else {
      clearInterval(timerInterval);
      countdownEnded = true;
      emitSound("end");
      io.emit("timerUpdate", timer, isPaused, "Ended", false);
    }
  }, 1000);
}

// Stops the running overtime and the countdown for good, returns the played overtime in seconds
function finishOvertime() {
  clearInterval(timerInterval);
  stopPauseTimer();
  isPaused = true;
  countdownEnded = true;
  extraTime.finished = true;
  return extraTime.seconds;
}

async function timerAvailable(socket) {
  try {
    const game = await Game.findOne({ status: "active" }, "penaltyShootout").lean().exec();
    if (game && game.penaltyShootout) {
      socket.emit("penaltyShootoutError", "Der Timer kann während des Elfmeterschießens nicht verändert werden.");
      return false;
    }
    return true;
  } catch (err) {
    console.error("Error checking timer availability:", err);
    socket.emit("penaltyShootoutError", "Der Timer konnte nicht verändert werden.");
    return false;
  }
}

// WebSocket logic
io.on('connection', (socket) => {

    // Zuschauer dürfen nur zuhören. Timer und Banner steuert nur, wer das Token
    // aus der Admin-Seite "playGame" mitbringt.
    let mayControl = false;
    try {
        mayControl = jwt.verify(socket.handshake.auth.token, jwtSecretkey).socketControl === true;
    } catch (err) { /* kein oder ungültiges Token: nur lesen */ }
    const control = (event, handler) => socket.on(event, (...args) => { if (mayControl) handler(...args); });

    control('playPauseGame', async () => {
        if (!await timerAvailable(socket)) return;
        if (countdownEnded) return;
        if (isPaused) {
            isPaused = false;
            stopPauseTimer();
            emitSound(gameStartedOnce ? 'resume' : 'start');
            gameStartedOnce = true;
            startTimerInterval();
            emitExtraState();
        } else {
            clearInterval(timerInterval);
            isPaused = true;
            emitSound('pause');
            startPauseTimer();
            emitTimerState();
        }
});

  control("resetGame", async duration => {
    if (!await timerAvailable(socket)) return;
    //duration is in seconds
    resetTimer(duration);
  });

  control("toggleOvertime", async () => {
    if (!await timerAvailable(socket)) return;
    // Can only be (de)activated while the regular countdown is still pending
    if (countdownEnded || extraTime.started) return;
    extraTime.enabled = !extraTime.enabled;
    emitExtraState();
  });

  control("endOvertime", async () => {
    if (!await timerAvailable(socket)) return;
    if (!extraTime.started || extraTime.finished) return;
    finishOvertime();
    emitSound("end");
    emitTimerState();
  });

  socket.on("getData", async () => {
    emitTimerState();
    try {
      const game = await Game.findOne({ status: "active" }).lean().exec();
      socket.emit("penaltyShootoutUpdate", shootoutPayload(game));
    } catch (err) {
      console.error("Error fetching penalty shootout:", err);
      socket.emit("penaltyShootoutError", "Elfmeterschießen konnte nicht geladen werden.");
    }
  });

  socket.on("disconnect", () => {
    //clearInterval(timerInterval);
    console.log("A user disconnected");
  });

  socket.on("getNextGame", async () => {
    try {
      const currentGame = await Game.findOne({ status: "active" }).exec();
      if (currentGame) {
        const nextGame = await Game.findOne({
          number: currentGame.number + 1,
        }).exec();
        if (nextGame) {
            try {
                const team1 = await Team.findById(nextGame.opponents[0]).exec();
                const team2 = await Team.findById(nextGame.opponents[1]).exec();
                nextGame.opponents[0] = team1.name;
                nextGame.opponents[1] = team2.name;
            } catch (err) {
                console.error("Error fetching team names for next game using dummies");
                nextGame.opponents[0] = nextGame.opponents[0].name;
                nextGame.opponents[1] = nextGame.opponents[1].name;
            }
          socket.emit("nextGameData", {
            time: nextGame.time.toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            }),
            opponents: nextGame.opponents,
            duration: nextGame.duration,
            gameDisplayName: nextGame.gameDisplayName,
          });
        }
      }
    } catch (err) {
      console.error("Error fetching next game: ", err);
    }
  });

  control("updateInfoBanner", message => {
    infoBannerMessage = message;
    console.log("Info banner message updated to: ", message);
    io.emit("updateInfoBanner", message);
  });
});

function resetTimer(duration) {
    clearInterval(timerInterval);
    stopPauseTimer();
    console.log('Resetting timer to: ', duration);
    timer = duration;
    isPaused = true;
    countdownEnded = false;
    gameStartedOnce = false;
    extraTime.enabled = false;
    extraTime.started = false;
    extraTime.finished = false;
    extraTime.seconds = 0;
    pauseState.current = 0;
    pauseState.total = 0;

    emitTimerState();
}

function shootoutPayload(game) {
  return {
    gameId: game ? String(game._id) : null,
    shootout: game && game.penaltyShootout ? summarize(game.penaltyShootout) : null,
  };
}

router.post("/:id/shootout/:action", async (req, res) => {
  try {
    const game = await Game.findById(req.params.id).lean().exec();
    if (!game || game.status !== "active") return res.status(409).send("Das Spiel ist nicht aktiv.");
    if (game.goals[0] !== game.goals[1]) return res.status(409).send("Elfmeterschießen ist nur bei Gleichstand möglich.");

    const action = req.params.action;
    let shootout = game.penaltyShootout;
    const filter = { _id: game._id, status: "active", goals: game.goals };
    if (action === "start") {
      if (shootout) return res.status(409).send("Das Elfmeterschießen wurde bereits gestartet.");
      filter.penaltyShootout = null;
      shootout = { starter: 0, kicks: [], finished: false, revision: 0 };
    } else {
      if (!shootout || shootout.finished) return res.status(409).send("Das Elfmeterschießen ist nicht aktiv.");
      filter["penaltyShootout.revision"] = shootout.revision;
      const state = summarize(shootout);
      if (action === "starter-0" || action === "starter-1") {
        if (shootout.kicks.length) return res.status(409).send("Die beginnende Mannschaft kann nach dem ersten Schuss nicht geändert werden.");
        shootout.starter = action === "starter-0" ? 0 : 1;
      } else if (action === "scored" || action === "missed") {
        if (state.winner !== null) return res.status(409).send("Das Elfmeterschießen ist bereits entschieden.");
        shootout.kicks.push({ team: state.nextTeam, scored: action === "scored" });
      } else if (action === "undo") {
        if (!shootout.kicks.length) return res.status(409).send("Es gibt keinen Schuss zum Zurücknehmen.");
        shootout.kicks.pop();
      } else if (action === "finish") {
        if (state.winner === null) return res.status(409).send("Das Elfmeterschießen ist noch nicht entschieden.");
        shootout.finished = true;
      } else {
        return res.status(400).send("Unbekannte Aktion.");
      }
      shootout.revision++;
    }

    const updated = await Game.findOneAndUpdate(filter, { $set: { penaltyShootout: shootout } }, { returnDocument: "after" }).lean().exec();
    if (!updated) return res.status(409).send("Das Spiel wurde zwischenzeitlich geändert. Bitte erneut versuchen.");
    if (action === "start") {
      clearInterval(timerInterval);
      stopPauseTimer();
      isPaused = true;
      countdownEnded = true;
      if (extraTime.started) extraTime.finished = true;
      emitTimerState();
    }
    const payload = shootoutPayload(updated);
    io.emit("penaltyShootoutUpdate", payload);
    res.json(payload);
  } catch (err) {
    console.error("Error updating penalty shootout:", err);
    res.status(500).send("Elfmeterschießen konnte nicht aktualisiert werden.");
  }
});

// Gesperrt, solange Teilnehmer nicht feststehen oder eine manuelle Entscheidung zum Spiel offen ist
async function getBlockReason(game) {
  if (game.opponents.some((o) => isDummy(o))) return "Die Teilnehmer dieses Spiels stehen noch nicht fest.";
  if (game.matchId) {
    const pending = await getPendingDecisions();
    const decision = pending.find((d) => (d.blocksMatches || []).includes(game.matchId));
    if (decision) return `Zuerst muss die Entscheidung "${decision.title}" getroffen werden.`;
  }
  return null;
}

// Render the game play page
router.get("/:id/play", async (req, res) => {
  try {
    const gameId = req.params.id;
    const game = await Game.findById(gameId).exec();

    if (await getBlockReason(game)) {
      return res.redirect("/schedule/list?blocked=" + game.number);
    }

    const team1 = await Team.findById(game.opponents[0]).exec();
    const team2 = await Team.findById(game.opponents[1]).exec();
    game.opponents[0] = team1.name;
    game.opponents[1] = team2.name;

    const durationInMillis = game.duration * 60 * 1000; // Convert minutes to milliseconds

    // set this to true if there are other games active
    const areOthergamesActive = await Game.exists({
      status: "active",
      _id: { $ne: gameId },
    }); // Check if there are other active games but not the current one
    const areOtherGamesActiveBool = Boolean(areOthergamesActive);

    // Fetch and pass counters data
    const counters = await genCounters.findOne({}); // Assuming you have a single document for counters

    res.render("layouts/playGame", {
      socketConfig: socketConfig,
      socketToken: jwt.sign({ socketControl: true }, jwtSecretkey, { expiresIn: "15h" }),
      game,
      durationInMillis,
      generalCounters: counters,
      areOtherGamesActiveBool,
      infoBannerMessage,
    });
  } catch (err) {
    console.error("Error fetching game for play: ", err);
    res.status(500).send("Internal Server Error");
  }
});

// Start the game and update game stati
router.post("/start/:id", async (req, res) => {
  try {
    const gameId = req.params.id;
    const game = await Game.findById(gameId).exec();

    const blockReason = await getBlockReason(game);
    if (blockReason) return res.status(409).send(blockReason);
    if (game.penaltyShootout) return res.status(409).send("Ein Spiel mit Elfmeterschießen kann nicht erneut gestartet werden.");

    await Game.updateMany({ status: "active" }, { status: "ENDE" }); // Set other active games to END When new game starts
    await Game.findByIdAndUpdate(gameId, { status: "active" }); // Set the game status to "active"

    resetTimer(game.duration * 60); // Reset the timer to the value 0 in seconds

    res.status(200).send("Game status set to active successfully");

    io.emit("reloadTVPage"); // Reload the TV page to show the updated game data
  } catch (err) {
    console.error("Error starting game: ", err);
    res.status(500).send("Internal Server Error");
  }
});

// change the game score
router.post("/:id/change-score/:teamId/:i", async (req, res) => {
  try {
    // Find the game by ID
    const game = await Game.findById(req.params.id).exec();

    if (game.penaltyShootout) {
      return res.status(409).send("Der Spielstand kann während eines Elfmeterschießens nicht geändert werden.");
    }
    // check wheter the goals will be decremented below 0 and if so, dont decrement
    if (game.goals[req.params.teamId - 1] < 1 && req.params.i == -1) {
      res.status(304).send("Goals cannot be decremented below 0");
    } else {
      // Increment the score for the specified team
      game.goals[req.params.teamId - 1] += parseInt(req.params.i);

      const { addRemoveSekt, allGoals } = await updateGenGoalsCounter(
        parseInt(req.params.i),
        parseInt(req.params.teamId)
      );
      const updatedCounters = await genCounters.findOne({}); // Fetch updated counters

      if (req.params.i == -1) {
        // -            // If the goal is decremented, remove the last goal from the game and player
        await removeLastGoalfromGameAndPlayer(game, req.params.teamId - 1);
      } else {
        // +           // If the goal is incremented, add the goal to the game object
        // Add this goal to the goal log into the game object
        game.goalsLog.push({
          timestamp: new Date(),
          //Save the game timpstamp in seconds wich is the game duration minus the current timer value
          gameTimestamp: game.duration * 60 - timer,
          teamIndex: req.params.teamId - 1,
          newScore: game.goals,
          sekt_won: addRemoveSekt === 1 ? true : false,
          goalIndex: game.goalsLog.length + 1,
          goalIndexTournament: allGoals,
        });
      }

      const updatedGame = await game.save(); // Save the updated game object

      res.status(200).json({ updatedGame, updatedCounters }); // Send the updated game object and counters as JSON

      if (addRemoveSekt !== 0) {
        // If the Sekt is won or removed
        const Sekt_Team_ID = parseInt(req.params.teamId); // Get the team ID that gets the Sekt
        if (addRemoveSekt === 1) {
          // If the sekt is won, increment the sektWon counter for the team
          const team = await Team.findById(
            game.opponents[Sekt_Team_ID - 1]
          ).exec(); // Fetch the team that gets the Sekt
          team.sektWon += 1; // Increment the sektWon counter for the team
          console.log(
            "Sektcounter incremented for team: ",
            team.name,
            " to: ",
            team.sektWon
          );
          await team.save(); // Save the updated team

          await genCounters.findOneAndUpdate(
            {},
            { $inc: { wonSektBottles: 1 } }
          ); // Increment the wonSektBottles counter

          io.emit("Sekt", team); // Emit an event to the TV page to show the Sekt
        } else if (addRemoveSekt === -1) {
          // If the sekt is removed, decrement the sektWon counter for the team ?
          //This solutuion is not perfect because if the goal wich let to the sekt is frm the other team whats happens then ?
          // //console.log('Sekt Team ID: ', Sekt_Team_ID);
          // const team = await Team.findById(game.opponents[Sekt_Team_ID-1]).exec(); // Fetch the team that gets the Sekt
          // team.sektWon -= 1; // Decrement the sektWon counter for the team
          // console.log('Sektcounter decremented for team: ', team.name, ' to: ', team.sektWon);
          // await team.save(); // Save the updated team
        }
      }

      io.emit("updateLiveGame", updatedGame);
    }
  } catch (err) {
    console.error("Error changing score: ", err);
    res.status(500).send("Internal Server Error");
  }
});

router.post("/:id/updateLivePage", async (req, res) => {
  try {
    const game = await Game.findById(req.params.id).exec();
    res.status(200).send("Game send to Live page successfully");
    io.emit("updateLiveGame", game);
    emitTimerState();
  } catch (err) {
    console.error("Error Updatng Live Page: ", err);
    res.status(500).send("Internal Server Error");
  }
});

// end a game
router.post("/:id/endGame", async (req, res) => {
  try {
    const gameId = req.params.id;
    const game = await Game.findById(gameId).exec();

    // Set the game status to "Ended" only if the status is "active"
    if (game.status == "active") {
      if (game.penaltyShootout && !game.penaltyShootout.finished) {
        return res.redirect(`/game/${gameId}/play?error=shootout`);
      }
      const mainSettings = await MainSettings.findOne();
      const template = loadTemplate(mainSettings.scheduleTemplate);

      // K.o.-Spiele dürfen laut Template nicht unentschieden enden
      if (isKnockoutDrawNotAllowed(game, template)) {
        return res.redirect(`/game/${gameId}/play?error=draw`);
      }

      // Stop the timer right away (also while it is running) and keep the played extra time
      const playedExtraTime = extraTime.started ? extraTime.seconds : 0;
      clearInterval(timerInterval);
      stopPauseTimer();
      isPaused = true;

      await Game.findByIdAndUpdate(gameId, {
        status: "Ended",
        extraTimeSeconds: playedExtraTime,
      });

      // Update the team data with the game results
      await writeGameDataToTeams(game, template);
      await genCounters.findOneAndUpdate({}, { $inc: { gamesPlayed: 1 } }); // Increment the overall gamesPlayed counter

      // Folgespiele (Platzhalter) anhand des Templates neu belegen und Endplatzierungen aktualisieren
      await new ScheduleGenerator(template, mainSettings).updateSchedule();
      await updateFinalRanks();

      resetTimer(0); // Reset the timer to the value 0 in seconds

      io.emit("reloadTVPage"); // Reload the TV page to show the updated game data
    }
    res.redirect("/schedule/list");
  } catch (err) {
    console.error("Error fetching game for END: ", err);
    res.status(500).send("Internal Server Error");
  }
});

function isKnockoutDrawNotAllowed(game, template) {
  const ko = template.knockout_stage || {};
  const isKnockout = game.matchId && phaseMatches(template).some((m) => m.match.id === game.matchId);
  const requireWinner = !ko.draw_resolution || ko.draw_resolution.require_winner !== false;
  return Boolean(isKnockout && requireWinner && gameWinner(game) === null);
}

const updateTeam = async (team, game, isWinner, template) => {
  const groupKey = template.group_stage.game_phase_key || "Group_Stage";
  const points = template.group_stage.points || { win: 3, draw: 1, loss: 0 };
  const isGroup = game.gamePhase === groupKey;
  team.gamesPlayed += 1;
  team.gamesPlayed_Group_Stage += isGroup ? 1 : 0;

  if (isWinner) {
    team.gamesWon += 1;
    team.points_Group_Stage += isGroup ? points.win : 0;
    team.points_General += points.win;
  } else if (game.goals[0] === game.goals[1] && (isGroup || gameWinner(game) === null)) {
    team.gamesDraw += 1;
    team.points_Group_Stage += isGroup ? points.draw : 0;
    team.points_General += points.draw;
  } else {
    team.gamesLost += 1;
    team.points_Group_Stage += isGroup ? points.loss : 0;
    team.points_General += points.loss;
  }

  if (game.opponents[0].toString() === team._id.toString()) {
    //check if the team is the first or second opponent
    team.goals[0] += game.goals[0]; //add the goals from the game to the team
    team.goals[1] += game.goals[1];

    if (isGroup) {
      team.goalsGroupStage[0] += game.goals[0]; //add the goals from the game to the gropstage goals
      team.goalsGroupStage[1] += game.goals[1];
    }
  } else {
    team.goals[0] += game.goals[1];
    team.goals[1] += game.goals[0];

    if (isGroup) {
      team.goalsGroupStage[0] += game.goals[1]; //add the goals from the game to the gropstage goals
      team.goalsGroupStage[1] += game.goals[0];
    }
  }
  return await team.save();
};

async function writeGameDataToTeams(game, template) {
  try {
    const isGroup = game.gamePhase === (template.group_stage.game_phase_key || "Group_Stage");
    const winner = isGroup && game.goals[0] === game.goals[1] ? null : gameWinner(game);
    await updateTeam(
      await Team.findById(game.opponents[0]),
      game,
      winner === 0,
      template
    );
    await updateTeam(
      await Team.findById(game.opponents[1]),
      game,
      winner === 1,
      template
    );
  } catch (err) {
    console.error("Error updating teams:", err);
  }
}

// render the live game view
router.get('/live', authorizeRoles('admin', 'beamer'), async (req, res) => {
  try {
      const game = await Game.findOne({ status: 'active' }).exec();

      // Read images from the /images/carousel directory
      const carouselImages = fs.readdirSync(path.join(__dirname, '../../public/images/carousel'))
      .filter(file => ['jpg', 'jpeg', 'png', 'gif', 'svg'].includes(file.split('.').pop().toLowerCase()));

      if (!game) {
        return res.render("layouts/liveGame", {
          socketConfig: socketConfig,
          game: null,
          noActiveGame: true,
          infoBannerMessage,
          carouselImages,
        });
      }

      // Fetch team names using the team IDs from the game object
      const team1 = await Team.findById(game.opponents[0]).exec();
      const team2 = await Team.findById(game.opponents[1]).exec();

      // Fetch main settings for live game page options
      const mainSettings = await MainSettings.findOne({}).exec();

      // Create team objects with name and logo data
      const teamData = {
        team1: {
          name: team1 ? team1.name : 'Team not found',
          logo: team1 ? team1.logo : null
        },
        team2: {
          name: team2 ? team2.name : 'Team not found', 
          logo: team2 ? team2.logo : null
        }
      };

      //if teamlogo path is null set it to default logo path
      if (!teamData.team1.logo || !teamData.team1.logo.path) {
        teamData.team1.logo =  {
          path: '/teamlogos/default_logo.png',
          position: { x: 0.5, y: 50 },
          scale: 0.5,
          backgroundColor: '#f8f9fa'
        };
      }
      if (!teamData.team2.logo || !teamData.team2.logo.path) {
        teamData.team2.logo =  {
          path: '/teamlogos/default_logo.png',
          position: { x: 0.5, y: 0.5 },
          scale: 0.5,
          backgroundColor: '#f8f9fa'
        };
      }

      // console.log('Team Logo Data path team 1: ', teamData.team1.logo ? teamData.team1.logo.path : 'No logo');
      // console.log('Team Logo Data path team 2: ', teamData.team2.logo ? teamData.team2.logo.path : 'No logo');

      // set them instead of the id - ATTENTION: dont change the db data
      game.opponents[0] = teamData.team1.name;
      game.opponents[1] = teamData.team2.name;
      
      res.render('layouts/liveGame', { 
        socketConfig: socketConfig, 
        game, 
        teamData,
        mainSettings,
        noActiveGame: false, 
        infoBannerMessage, 
        carouselImages 
      });

    } catch (err) {
        console.error('Error fetching live games: ', err);
        res.status(500).send('Internal Server Error');
    }
});

// Function to update allGoals counter
async function updateGenGoalsCounter(increment, teamId) {
  try {
    let counters = await genCounters.findOne({}); // Assuming you have a single document for counters
    if (!counters) {
      counters = new genCounters({
        allGoals: 0,
        gamesPlayed: 0,
        goalSektCounter: 0,
      }); // Create a new counters document with allGoals set to 0
    }
    counters.allGoals += increment; // Increment allGoals counter (if increment is negative, it will decrement)
    if (counters.allGoals <= -1) {
      counters.allGoals = 0;
    } // If allGoals can not be negative, set it to 0

    const TeamID = teamId;

    counters.goalSektCounter -= increment; // Decrement goalSektCounter counter (if increment is negative, it will increment)

    const mainSettings = await MainSettings.findOne({}); // Fetch main settings
    const goalsforSekt = mainSettings.goalsforSekt;

    if (counters.goalSektCounter <= 0) {
      // If goalSektCounter counter is 0 or less the team wins an Sekt, reset it to default value
      // console.log('Sekt won by team: ', TeamID);
      counters.goalSektCounter = goalsforSekt;
      await counters.save(); // Save the updated counter value
      return { addRemoveSekt: +1, allGoals: counters.allGoals }; // Returning an object with named properties
    } else if (counters.goalSektCounter > goalsforSekt) {
      // If goalSektCounter counter is higher than the default value, reset it to default value (this means that the teams sekt is withdrawn)
      counters.goalSektCounter = 1; // Reset the goalSektCounter counter to 1 because when the goal wich had set the counter to the goalsforSekt is removed, the counter should be 1 goal until sekt is won
      await counters.save(); // Save the updated counter value
      // return { teamId: TeamID, allGoals: counters.allGoals, removeSekt: true}; // Returning an object with named properties
      return { addRemoveSekt: -1, allGoals: counters.allGoals }; // Returning an object with named properties
    } else {
      await counters.save(); // Save the updated counter value
      return { addRemoveSekt: 0, allGoals: counters.allGoals }; // Returning an object with named properties
    }
  } catch (err) {
    console.error("Error updating allGoals counter: ", err);
    return { addRemoveSekt: 0, allGoals: -1 }; // Returning an object with named properties
  }
}

// Auto-play games for testing purposes
router.post("/autoPlayGames/:limit", async (req, res) => {
  try {
    const limit = parseInt(req.params.limit);

    let lastGamePlayed = 0;

    
    const settingsForTemplate = await MainSettings.findOne({});
    const template = loadTemplate(settingsForTemplate.scheduleTemplate);

    for(lastGamePlayed; lastGamePlayed <= limit; lastGamePlayed++) {
      let games = await Game.find({ status: { $ne: "Ended" }, number: { $lte: limit } }).sort({ number: 1 }).exec();
      let playedAny = false;

      for (const game of games) {   // Loop through all games fetched
          if (game.opponents.some((o) => isDummy(o))) {
              continue; // Teilnehmer stehen noch nicht fest
          }

          console.log("Auto-playing game: ", game.number);

          let goalsTeam1 = Math.floor(Math.random() * 8); // Random number between 0 and 7
          let goalsTeam2 = Math.floor(Math.random() * 8);

          // Spiele, die laut Template nicht unentschieden enden dürfen, bekommen immer einen Sieger
          if (goalsTeam1 === goalsTeam2 && isKnockoutDrawNotAllowed({ matchId: game.matchId, goals: [goalsTeam1, goalsTeam2] }, template)) {
              if (Math.random() < 0.5) {
                  goalsTeam1 += 1;
              } else {
                  goalsTeam2 += 1;
              }
          }

          game.goals = [goalsTeam1, goalsTeam2];

          // Generate random goal timestamps
          game.goalsLog = [];
          let goalIndexTournament = await genCounters.findOne({}).exec().then(counters => counters.allGoals);
          let goalSektCounter = await genCounters.findOne({}).exec().then(counters => counters.goalSektCounter);
          const mainSettings = await MainSettings.findOne({}); // Fetch main settings
          const goalsforSekt = mainSettings.goalsforSekt;

          for (let i = 0; i < goalsTeam1 + goalsTeam2; i++) {
              const teamIndex = i < goalsTeam1 ? 0 : 1;
              goalIndexTournament++;
              goalSektCounter--;

              let sekt_won = false;
              if (goalSektCounter <= 0) {
                  sekt_won = true;
                  goalSektCounter = goalsforSekt;

                  const team = await Team.findById(game.opponents[teamIndex]).exec();
                  team.sektWon += 1;
                  await team.save();
                  await genCounters.findOneAndUpdate({}, { $inc: { wonSektBottles: 1 } });
              }

              game.goalsLog.push({
                  timestamp: new Date(),
                  gameTimestamp: Math.floor(Math.random() * game.duration * 60),
                  teamIndex: teamIndex,
                  newScore: teamIndex === 0 ? [i + 1, goalsTeam2] : [goalsTeam1, i + 1],
                  goalIndex: i + 1,
                  sekt_won: sekt_won,
                  goalIndexTournament: goalIndexTournament
              });
          }

          await genCounters.findOneAndUpdate({}, { allGoals: goalIndexTournament, goalSektCounter: goalSektCounter });

          // Update game status to "Ended"
          game.status = "Ended";
          playedAny = true;
          await game.save();

          // Update team and general counters
          await writeGameDataToTeams(game, template);
          await genCounters.findOneAndUpdate({}, { $inc: { gamesPlayed: 1 } });

          // Platzhalter-Spiele anhand des Templates neu belegen
          const changed = await new ScheduleGenerator(template, mainSettings).updateSchedule({ autoResolve: true });
          await updateFinalRanks();
          if (changed > 0) break; // Neue Paarungen: Spiele neu laden
      }
      if (!playedAny) break;
  }

    res.status(200).send("Spiele erfolgreich automatisch gespielt.");
  } catch (err) {
    console.error("Fehler beim automatischen Spielen der Spiele: ", err);
    res.status(500).send("Interner Serverfehler.");
  }
});

module.exports = { router, getInfoBannerMessage: () => infoBannerMessage };
