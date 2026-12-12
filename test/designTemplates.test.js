const assert = require('assert');
const path = require('path');
const {
    templatesDir,
    listTemplates,
    resolveTemplatePath,
    listMedia,
    resolveMediaPath
} = require('../src/services/designTemplates');

describe('Design template files', function () {
    it('lists and resolves the shipped certificate, presentation, and image files', function () {
        assert.ok(listTemplates('certificate').includes('certificate_template.html'));
        assert.ok(listTemplates('presentation').includes('template.pptx'));
        assert.ok(listMedia().includes('logo.png'));
        assert.strictEqual(resolveTemplatePath('certificate_template.html', 'certificate'),
            path.join(templatesDir, 'certificate_template.html'));
        assert.strictEqual(resolveTemplatePath('template.pptx', 'presentation'),
            path.join(templatesDir, 'template.pptx'));
        assert.strictEqual(resolveMediaPath('logo.png'), path.join(templatesDir, 'logo.png'));
    });

    it('rejects paths outside the template directory and files with the wrong type', function () {
        assert.throws(() => resolveTemplatePath('../package.json', 'certificate'), TypeError);
        assert.throws(() => resolveTemplatePath('template.pptx', 'certificate'), TypeError);
        assert.throws(() => resolveMediaPath('../package.json'), TypeError);
    });
});
