# Morgan Group website

The landing page for the Morgan Group at the John Innes Centre, published with GitHub Pages at <https://morgangroup-jic.github.io/>.

## Editing the website

Go to **<https://morgangroup-jic.github.io/admin/>** and click **Sign In with GitHub**.

You can sign in if you are a member of the [MorganGroup-JIC](https://github.com/MorganGroup-JIC) organisation on GitHub **and** have write access to this repository (see [Who can edit](#who-can-edit)). The first time, GitHub asks you to authorise the *Morgan Group website editor* app.

The editor has four pages:

| Page | What's on it |
|---|---|
| **Introduction** | The opening sentence, the introduction paragraphs, the group leader's photo and text, the video caption, and the description search engines show |
| **People** | One card per person: name, role, photo, a short bio and a profile link. On the site they appear in a carousel, in a new random order on every visit. Without a photo, a person's initials are shown. Remove everyone and the People section, and its menu link, disappear. |
| **Tools** | One card per tool: name, icon, description, tags and the two buttons' links. Drag cards to reorder them. |
| **Publications** | The selected publications (title, authors, journal, year, DOI link) and the buttons under them |

Text has a small toolbar for **bold**, *italic* (use it for species names) and links. Pictures you upload are saved in `media/`.

When you click **Save**, the change is saved to this repository under your name, and the live site updates about a minute later. Every change is in the [history](https://github.com/MorganGroup-JIC/MorganGroup-JIC.github.io/commits/main), so anything can be undone.

The layout, colours, logos and video are not in the editor; they are in `index.html`.

## How it works

- **The page.** `index.html` is a template. On every change to `main`, the *Website* workflow (`.github/workflows/pages.yml`) runs [Jekyll](https://jekyllrb.com/), filling it in from the files in `_data/` (`home.yml`, `people.yml`, `tools.yml`, `publications.yml`). You can also edit those files directly on GitHub.
- **Photos.** Before Jekyll runs, `scripts/make_thumbnails.py` makes small, square copies of the leader's and each person's photo at 1×, 2× and 3× the size they're shown at. It uses a high-quality filter, and the page lets each screen pick the size it needs. Without this, browsers shrink large uploads roughly, and they look grainy on ordinary (non-Retina) monitors. Photos of any size work, and the uploaded originals are never changed. The copies are made fresh on every build and aren't stored in the repository. A photo that's missing or damaged shows the person's initials instead.
- **The editor.** `admin/` holds [Sveltia CMS](https://sveltiacms.app/), an open-source editor that runs in the browser. `admin/config.yml` lists the editable fields. It loads the latest Sveltia CMS from its CDN, as Sveltia recommends, so security fixes arrive without anyone updating it.
- **Signing in.** A web page can't keep a secret, so signing in with GitHub goes through a small service of ours, in `cms-auth/`, which runs free on Cloudflare Workers. It turns away anyone who isn't a member of MorganGroup-JIC. It only hands the GitHub token to this website, and it checks membership again each time the token is renewed (every 8 hours).
- **What a token can do.** Sign-in uses a GitHub App that belongs to the organisation and is installed on this repository only. An editor's token can change this website and nothing else on their GitHub account. GitHub also refuses saves from anyone without write access.

### Who can edit

Two things are needed: membership of MorganGroup-JIC (checked by the sign-in service) and write access to this repository (checked by GitHub). Organisation owners have both. Everyone else gets write access through the [Website editors](https://github.com/orgs/MorganGroup-JIC/teams/website-editors) team, which can write to this repository and nothing else.

- **Add someone already in the organisation:** open the team and click **Add a member**. Team maintainers can do this, as well as owners.
- **Add someone new to the organisation:** an owner invites them under **People > Invite member** and ticks **Website editors** in the invitation. GitHub doesn't let team maintainers invite people into the organisation; they can only add existing members.
- **Let an editor add other editors:** in the team's **Members** tab, change their role to **Maintainer**.

Someone removed from the team can no longer save. Someone who leaves the organisation can't sign in again, and is signed out at their next token renewal.

## One-time setup

An organisation owner does this once. It takes about 15 minutes. You need [Node.js](https://nodejs.org/) for the `npx` commands.

1. **Deploy the sign-in service.** Create a free [Cloudflare](https://dash.cloudflare.com/sign-up) account. Then, in this repository:

   ```bash
   cd cms-auth
   npx wrangler login
   npx wrangler deploy
   ```

   Note the address it prints, `https://morgan-group-website-login.<your-subdomain>.workers.dev`. It's called `SERVICE` below.

2. **Register the GitHub App**, owned by the organisation. Open this link, replacing `SERVICE` with your address in the `callback_urls[]` part:

   `https://github.com/organizations/MorganGroup-JIC/settings/apps/new?name=Morgan+Group+website+editor&url=https://morgangroup-jic.github.io/admin/&callback_urls[]=SERVICE/callback&public=false&webhook_active=false&contents=write&members=read`

   Check the form before clicking **Create GitHub App**:
   - **Callback URL**: `SERVICE/callback`
   - **Expire user authorization tokens**: ticked
   - **Request user authorization (OAuth) during installation**: not ticked
   - **Webhook**: not active
   - **Repository permissions > Contents**: Read and write
   - **Organization permissions > Members**: Read-only
   - **Where can this GitHub App be installed?**: Only on this account

   On the app's page, note the **Client ID**, then click **Generate a new client secret**.

3. **Install the app** on the organisation: on the app's page, go to **Install App > MorganGroup-JIC > Only select repositories > MorganGroup-JIC.github.io > Install**.

4. **Give the service the app's credentials.** Paste each one when asked:

   ```bash
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   ```

   Keep the secret out of the repository and out of chats. If it ever leaks, generate a new one on the app's page and repeat this step.

5. **Point the editor at the service.** In `admin/config.yml`, set `base_url` to `SERVICE`.

6. **Choose who can edit**, as in [Who can edit](#who-can-edit).

7. Open <https://morgangroup-jic.github.io/admin/> and sign in.

## Working on the site

Preview locally with the same Jekyll version as GitHub Pages (3.10). Run the photo script first if you want the sharp copies; without it the page uses the original photos. macOS's built-in Ruby is too old, so use Homebrew's:

```bash
brew install ruby
"$(brew --prefix)"/opt/ruby/bin/gem install jekyll:3.10.0 kramdown-parser-gfm
python3 -m pip install pillow pyyaml
python3 scripts/make_thumbnails.py
jekyll build && python3 -m http.server -d _site 4000
```

(`jekyll` is installed in Ruby's gem folder, e.g. `/opt/homebrew/lib/ruby/gems/4.0.0/bin`; add it to your `PATH`.) Then open <http://localhost:4000>.

Tests for the sign-in service, which fake GitHub's replies:

```bash
node --test cms-auth/
```

GitHub Pages must be set to build from GitHub Actions (**Settings > Pages > Build and deployment > Source: GitHub Actions**), so that the photo step runs. Every build is listed under the repository's **Actions** tab.

After changing `cms-auth/worker.js`, redeploy it with `npx wrangler deploy` from `cms-auth/`.

A repository in this organisation with GitHub Pages turned on is published at `https://morgangroup-jic.github.io/<RepoName>/`, which is the address to use for a tool's **App address**.
