# Cornerstone Exterior Solutions

Hugo website for Cornerstone Exterior Solutions, configured for Hugo Extended 0.164.0 and Netlify.

## Local development

Run `hugo server` and open the local address shown by Hugo.

## Production build

Run `hugo --gc --minify`. The generated site is written to `public/`.

## Netlify

The repository includes `netlify.toml` with the production build command, publish directory, Hugo version, security headers, and contact-success redirect.

The contact page uses Netlify Forms with a honeypot field. After the first deploy, confirm that the `contact` form appears in Netlify and add an email notification for `caleb@cornerstonecrewmo.com` under the site’s form notification settings.

## Site content

- **Business facts** (name, phone, email, home base, service towns, roofing distance) are in `data/company.yml`. The footer, the contact page, the search-engine data and `/llms.txt` all read them from there, so they always agree. Keep the towns and services in step with the Cornerstone app's business settings.
- **Home page sections** (services, photos, service area, questions, estimate panel) are the front matter of `content/_index.md`. Each service's `id` is its link, for example `/#roofing`.
- **Other pages** are in `content/`. Front matter `seo_title` sets the browser and search-result title (the site name is added after it), `description` sets the search-result summary, `heading` gives a fuller page heading than the menu title, and `noindex: true` keeps a page out of search results.
- **Photos** are in `assets/images/work/`, named for what they show. Hugo makes WebP copies in several sizes when it builds; the gallery's `alt` text should describe the photo for people who cannot see it. The header slideshow uses `headerImages` in `config.toml`.
- **Fonts** (Quattrocento and Vollkorn) are served from `static/fonts/` under the SIL Open Font License.

## Search engines and AI assistants

Every page gets a title, description, canonical link and link-preview tags (`layouts/partials/seo/head.html`), and Schema.org data describing the business, its services, towns and questions (`layouts/partials/seo/structured-data.html`). Hugo also writes:

- `/sitemap.xml`, with the home page's photos (`layouts/sitemap.xml`);
- `/robots.txt`, which allows search engines and AI crawlers and names the sitemap (`layouts/robots.txt`);
- `/llms.txt`, a plain-text summary for AI assistants (`layouts/index.llms.txt`).

The file named like `static/8f5a43281f2695d1c0d365cf30d3f2d5.txt` is the site's IndexNow key. It lets the site tell Bing and other IndexNow search engines about changed pages right away (POST the page addresses to `https://api.indexnow.org/indexnow` with that key).

## Online agreements

Customers can open an estimate from a link in their email and accept it on this site.

- **The page** is `static/agreement/` (`index.html`, `agreement.js`, `agreement-core.js`, `agreement.css`). It is a plain page that Hugo copies as it is. The link looks like `https://cornerstonecrewmo.com/agreement/#…`.
- **The function** is `netlify/functions/agreements.mjs`, served at `/api/agreements/*`. Its rules are in `netlify/agreements/core.mjs`. It keeps agreements in Netlify Blobs, in the store named `agreements`.
- **Privacy.** The Cornerstone app on the business's computer encrypts each estimate before sending it here. The key is the part of the link after `#`, which a browser never sends to a server. This site stores sealed data only and cannot read a customer's name, address, prices or signature. Search engines are told to skip the page.
- **Who may publish.** `netlify/agreements/publishers.mjs` lists the fingerprint of each computer allowed to publish. A fingerprint is not a password. In Cornerstone, Settings → Online agreements shows the fingerprint after a refused connection. Add it there, push, and connect again.
- **Nothing to set in Netlify.** There are no environment variables or secrets. `package.json` exists only so Netlify installs `@netlify/blobs` for the function; Hugo still builds the site.

### Tests

Run `node --test "tests/*.test.mjs"` (Node 22 or newer). The tests need no Netlify account: they keep agreements in memory.

To look at the page on your own computer, run `node tests/dev-server.mjs --port 8899` and open `http://127.0.0.1:8899/agreement/`.
