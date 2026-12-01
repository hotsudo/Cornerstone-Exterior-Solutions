# Cornerstone Exterior Solutions

Hugo website for Cornerstone Exterior Solutions, configured for Hugo Extended 0.164.0 and Netlify.

## Local development

Run `hugo server` and open the local address shown by Hugo.

## Production build

Run `hugo --gc --minify`. The generated site is written to `public/`.

## Netlify

The repository includes `netlify.toml` with the production build command, publish directory, Hugo version, security headers, and contact-success redirect.

The contact page uses Netlify Forms with a honeypot field. After the first deploy, confirm that the `contact` form appears in Netlify and add an email notification for `info@cornerstoneexteriorsolutions.co` under the site’s form notification settings.

## Site content

- Company contact information is stored in `data/company.yml`.
- Main page content is stored in `content/`.
- Existing images are stored in `static/` and the root site icon remains in place.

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
