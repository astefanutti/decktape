export const create = page => new Inspire(page);

class Inspire {

  constructor(page) {
    this.page = page;
  }

  getName() {
    return 'Inspire';
  }

  isActive() {
    return this.page.evaluate(_ =>
      typeof Inspire === 'object');
  }

  async configure() {
    // The optional timer may be absent (#352), or only created once the slideshow initializes,
    // possibly after the page has loaded, so hide it with a stylesheet rather than by styling
    // the element. A constructed stylesheet is not subject to CSP, contrary to an inline <style>.
    await this.page.evaluate(_ => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync('#timer { display: none !important }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });
    // The slides are only available once the slideshow has initialized
    try {
      await this.page.waitForFunction(_ => Array.isArray(Inspire.slides), { timeout: 30000 });
    } catch (error) {
      throw Error(`The Inspire.js slideshow has not initialized: ${error.message}`);
    }
  }

  slideCount() {
    return this.page.evaluate(_ =>
      document.querySelectorAll('.slide, .delayed, .delayed-children > *').length);
  }

  hasNextSlide() {
    return this.page.evaluate(_ => Inspire.index + 1 in Inspire.slides);
  }

  nextSlide() {
    return this.page.evaluate(_ => Inspire.next(false));
  }

  currentSlideIndex() {
    return this.page.evaluate(_ => Inspire.slides[Inspire.slide].id);
  }
}
