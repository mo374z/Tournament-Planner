const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const yaml = require('js-yaml');
const fs = require('fs');

const User = mongoose.model('User');

const { verifyToken, isAdmin, jwtSecretkey } = require('../middleware/auth');
const { initialAdminPassword } = require('../models/db');
const loginLimiter = require('../middleware/loginLimiter');

var router = express.Router();

const cookieParser = require('cookie-parser');
router.use(cookieParser());
router.use((req, res, next) => {
    res.locals.username = req.username;
    res.locals.userrole = req.userRole;
    next();
});


router.get('/register',verifyToken, isAdmin,  (req, res) => {
    const username = req.username;
    const userrole = req.userRole;
    res.render('layouts/registerUser' , { username, userrole }); // Render the registration page
});


// User list endpoint
router.get('/list', verifyToken, isAdmin, async (req, res) => {
    const users = await User.find({}); // Fetch all users from the database
    res.render('layouts/userlist', { users }); // 'userlist' ist der Name Ihrer Benutzerliste-Vorlage
  });


// router.get('/createDevUser', async (req, res) => {      // Create a Development User - only for testing adress: /user/createDevUser
//     try {
//         createDevUser();
//         res.status(201).send('Dev User Registration successful - Username: admin, Password: admin');
//     } catch (error) {
//         console.error('Error creating dev user:', error);
//         res.status(500).send('Internal Server Error');
//     }
// });

//funktion to check if there are users in the database
async function checkForUsers() {
    try {
        const users = await User.find({}); // Fetch all users from the database
        if (users.length === 0) {
            createDevUser();
            console.log('No users found. Created dev user');
        }
        else {
            console.log(users.length + ' users found');
        }
    } catch (error) {
        console.error('Error checking for users:', error);
    }
}


//function to create a the dev user
async function createDevUser() {
    try {
            let password = initialAdminPassword();
            const plainPassword = password;
            const username = "admin";
            const role = "admin";

            const existingUser = await User.findOne({ username });

            if (existingUser) {
                return res.status(400).send('User already exists');
            }

            const hashedPassword = await bcrypt.hash(password, 10);

            password = hashedPassword;
            
            // Create a new user
            const newUser = new User({ username, password, role });
            await newUser.save();

            console.log('\x1b[31m%s\x1b[0m', `Admin-Benutzer angelegt - Username: admin, Passwort: ${process.env.ADMIN_PASSWORD ? '(ADMIN_PASSWORD)' : plainPassword}`);

            //res.redirect('/user/login');
        } catch (error) {
            console.error('Error creating dev user:', error);
        }
}
            


// User registration endpoint
router.post('/register', verifyToken, isAdmin, async (req, res) => {
    let { username, password, role } = req.body;

    try {
        // Check if the username already exists in the database
        const existingUser = await User.findOne({ username });

        if (existingUser) {
            return res.status(400).send('Username already exists');
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        password = hashedPassword;
        
        // Create a new user
        const newUser = new User({ username, password, role });
        await newUser.save();

        // You might also generate a JWT token here for immediate login after registration

        res.status(201).send('Registration successful');
        //res.redirect('/user/login');
    } catch (error) {
        console.error('Error during registration:', error);
        res.status(500).send('Internal Server Error');
    }
});


router.get('/login', (req, res) => {
    res.render('layouts/loginPage'); // Render the login page
});


// User login endpoint
router.post('/login', async (req, res) => {
    const { username, password } = req.body;

    const waitSeconds = loginLimiter.blockedFor(req.ip);
    if (waitSeconds) {
        res.set('Retry-After', String(waitSeconds));
        return res.status(429).send(`Zu viele Fehlversuche. Bitte in ${Math.ceil(waitSeconds / 60)} Minuten erneut versuchen.`);
    }

    try {
        // Check if the username exists in the database
        const user = await User.findOne({ username });

        if (!user) {
            loginLimiter.recordFail(req.ip);
            return res.status(401).send('User not found');
        }

        // Check if the password is correct
        const validPassword = await bcrypt.compare(password, user.password);

        if (!validPassword) {
            loginLimiter.recordFail(req.ip);
            return res.status(401).send('Invalid password');
        }

        // Generate a JWT token upon successful login, including the role
        const token = jwt.sign(
            {
                username: user.username,
                role: user.role, // Include the role in the token payload
            },
            jwtSecretkey,
            { expiresIn: '15h' } // Set token expiration to 15 hours
        );

        // Save the token in a cookie
        res.cookie('jwt', token, {
            httpOnly: true,
            secure: req.secure, // hinter Caddy (TRUST_PROXY) bei HTTPS wahr, lokal über HTTP falsch
            sameSite: 'lax',
            maxAge: 54000000, // 15 hours in milliseconds
        });

        // Redirect based on user role
        if (user.role === 'beamer') {
            res.redirect('/game/live'); // Redirect beamer users to Live Game page
        } else if (user.role === 'cashier') {
            res.redirect('/cashier/order'); // Redirect cashier to order page
        } else {
            res.redirect('/'); // Redirect other users to main page
        }
    } catch (error) {
        console.error('Error during login:', error);
        res.status(500).send('Internal Server Error');
    }
});

router.get('/logout', (req, res) => {
    res.clearCookie('jwt'); // Clear the JWT token cookie
    res.redirect('/user/login'); // Redirect to the login page or any desired page after logout
});


// POST route to delete admin user /mainSettings/deleteAdmin
router.post('/deleteAdmin', verifyToken, isAdmin, async (req, res) => {
    try {
        // Find and delete the admin user
        await User.deleteOne({ username: 'admin' });

        // Redirect to the main settings page after deleting the admin user
        res.redirect('/mainSettings');
    } catch (err) {
        console.error('Error deleting admin user:', err);
        res.status(500).send('Internal Server Error');
    }
});

// Route zum Löschen eines Benutzers
router.post('/delete', verifyToken, isAdmin, async (req, res) => {
    try {
        const { username } = req.body;
        if (username !== req.username) {
            await User.deleteOne({ username });
        }
        res.redirect('/user/list');
    } catch (err) {
        console.error('Fehler beim Löschen des Benutzers:', err);
        res.status(500).send('Interner Serverfehler');
    }
});



// Change the password of a user; requires the password of the logged-in admin
router.post('/changePassword', express.json(), verifyToken, isAdmin, async (req, res) => {
    try {
        const { username, newPassword, adminPassword } = req.body;
        if (!username || !newPassword || !adminPassword) {
            return res.status(400).send('Bitte alle Felder ausfüllen');
        }
        const admin = await User.findOne({ username: req.username });
        if (!admin || !(await bcrypt.compare(adminPassword, admin.password))) {
            return res.status(403).send('Admin-Passwort ist falsch');
        }
        const user = await User.findOne({ username });
        if (!user) {
            return res.status(404).send('Benutzer nicht gefunden');
        }
        user.password = await bcrypt.hash(newPassword, 10);
        await user.save();
        res.status(200).send('Passwort geändert');
    } catch (err) {
        console.error('Fehler beim Ändern des Passworts:', err);
        res.status(500).send('Interner Serverfehler');
    }
});

// Creates the standard users if they don't exist yet.
// Kein "Passwort = Benutzername": jedes Konto bekommt ein Zufallspasswort, das nur hier einmal angezeigt wird.
router.post('/createDefaultUsers', verifyToken, isAdmin, async (req, res) => {
    try {
        const defaults = [
            { username: 'kassierer', role: 'cashier' },
            { username: 'beamer', role: 'beamer' },
            { username: 'tv', role: 'TV' }
        ];
        const created = [];
        for (const { username, role } of defaults) {
            if (await User.findOne({ username })) continue;
            const plainPassword = require('crypto').randomBytes(9).toString('base64url');
            const password = await bcrypt.hash(plainPassword, 10);
            await new User({ username, password, role }).save();
            created.push(`${username}: ${plainPassword}`);
        }
        if (created.length === 0) return res.redirect('/user/list');
        res.send(`<p>Standard-Benutzer angelegt. Die Passwörter werden nur jetzt angezeigt:</p><pre>${created.join('\n')}</pre><a href="/user/list">Zurück zur Benutzerliste</a>`);
    } catch (err) {
        console.error('Fehler beim Erstellen der Standard-Benutzer:', err);
        res.status(500).send('Interner Serverfehler');
    }
});

/* router.get('/protected', verifyToken, (req, res) => {
    if (req.userRole !== 'admin') {
        return res.status(403).send('Access denied. Requires admin role');
    }
    
    res.status(200).send('You have access to this protected admin route: ' + req.username + ' role: ' + req.userRole);
}); */



//export the router and the checkForUsers function
module.exports = { router, checkForUsers };