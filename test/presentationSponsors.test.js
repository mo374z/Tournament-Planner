const assert = require('assert');
const path = require('path');
const AdmZip = require('adm-zip');
const Automizer = require('pptx-automizer').default;
const { addSponsorSlides, getSlideSize, layoutSponsorImages } = require('../src/services/presentationSponsors');

const root = path.join(__dirname, '..');
const templatePath = path.join(root, 'public', 'templates', 'template.pptx');

function templateWithHint() {
  const zip = new AdmZip(templatePath);
  const shape = (id, name, runs) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p>${runs.map(text => `<a:r><a:t>${text}</a:t></a:r>`).join('')}</a:p></p:txBody></p:sp>`;
  const hint = shape(60000, 'Sponsor-Hinweis', ['Sponsoren werden hier automatisch eingefügt ', '{spon', 'soren}']);
  const keep = shape(60001, 'Anderer Text', ['Dieser Text bleibt']);
  for (const number of [3, 4]) {
    const file = `ppt/slides/slide${number}.xml`;
    const xml = zip.readAsText(file);
    assert.ok(xml.includes('</p:spTree>'));
    zip.updateFile(file, Buffer.from(xml.replace('</p:spTree>', hint + keep + '</p:spTree>')));
  }
  return zip.toBuffer();
}

async function outputSlides(zip) {
  const presentation = await zip.file('ppt/presentation.xml').async('string');
  const relations = await zip.file('ppt/_rels/presentation.xml.rels').async('string');
  const targets = new Map(Array.from(relations.matchAll(/<Relationship\b([^>]+)\/>/g), match => {
    const attrs = match[1];
    return [/\bId="([^"]+)"/.exec(attrs)?.[1], /\bTarget="([^"]+)"/.exec(attrs)?.[1]];
  }));
  const ids = Array.from(presentation.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g), match => match[1]);
  return Promise.all(ids.map(id => zip.file('ppt/' + targets.get(id)).async('string')));
}

describe('Sponsor slide placeholder', function () {
  for (const imageCount of [0, 1, 7]) {
    it(`removes the hint from generated sponsor slides with ${imageCount} images`, async function () {
      const template = templateWithHint();
      const imagePath = path.join(root, 'public', 'templates', 'logo.png');
      const images = Array.from({ length: imageCount }, (_, index) => ({ name: `Sponsor ${index + 1}`, path: imagePath, ratio: 1 }));
      const pages = layoutSponsorImages(images, getSlideSize(templatePath));
      const presentation = new Automizer({ removeExistingSlides: false, autoImportSlideMasters: true, autoImportLayouts: true })
        .loadRoot(template).load(template, 'slide');
      addSponsorSlides(presentation, pages, 0);
      const slides = await outputSlides(await presentation.getJSZip());
      const count = Math.max(1, pages.length);
      for (const slide of slides.slice(2, 2 + count)) {
        assert.doesNotMatch(slide, /Sponsor-Hinweis|Sponsoren werden hier automatisch eingefügt/);
        assert.match(slide, /Dieser Text bleibt/);
      }
      assert.match(slides[2 + count], /Sponsor-Hinweis/);
      for (const image of images) assert.ok(slides.slice(2, 2 + count).some(slide => slide.includes(image.name)));
    });
  }
});
