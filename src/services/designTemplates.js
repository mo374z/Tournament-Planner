const fs = require('fs');
const path = require('path');

const templatesDir = path.resolve(__dirname, '../../public/templates');
const templateExtensions = {
    certificate: '.html',
    presentation: '.pptx'
};
const mediaExtensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);

function isRegularFile(filePath) {
    try {
        return fs.lstatSync(filePath).isFile();
    } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
    }
}

function listTemplates(type) {
    const extension = templateExtensions[type];
    if (!extension) throw new TypeError('Unbekannter Vorlagentyp.');
    if (!fs.existsSync(templatesDir)) return [];
    return fs.readdirSync(templatesDir)
        .filter(file => path.extname(file).toLowerCase() === extension)
        .filter(file => isRegularFile(path.join(templatesDir, file)))
        .sort((a, b) => a.localeCompare(b, 'de'));
}

function resolveTemplatePath(filename, type) {
    const extension = templateExtensions[type];
    if (!extension || typeof filename !== 'string' ||
        filename !== path.basename(filename) || /[\/\\\x00-\x1f]/.test(filename) ||
        path.extname(filename).toLowerCase() !== extension) {
        throw new TypeError('Ungültiger Vorlagenname.');
    }

    const filePath = path.resolve(templatesDir, filename);
    if (path.dirname(filePath) !== templatesDir || !isRegularFile(filePath)) {
        throw new Error(`Vorlage nicht gefunden: ${filename}`);
    }
    return filePath;
}

function listMedia() {
    if (!fs.existsSync(templatesDir)) return [];
    return fs.readdirSync(templatesDir)
        .filter(file => mediaExtensions.has(path.extname(file).toLowerCase()))
        .filter(file => isRegularFile(path.join(templatesDir, file)))
        .sort((a, b) => a.localeCompare(b, 'de'));
}

function resolveMediaPath(filename) {
    if (typeof filename !== 'string' ||
        filename !== path.basename(filename) || /[\/\\\x00-\x1f]/.test(filename) ||
        !mediaExtensions.has(path.extname(filename).toLowerCase())) {
        throw new TypeError('Ungültiger Medienname.');
    }

    const filePath = path.resolve(templatesDir, filename);
    if (path.dirname(filePath) !== templatesDir || !isRegularFile(filePath)) {
        throw new Error(`Medium nicht gefunden: ${filename}`);
    }
    return filePath;
}

module.exports = {
    templatesDir,
    mediaExtensions,
    listTemplates,
    resolveTemplatePath,
    listMedia,
    resolveMediaPath
};
