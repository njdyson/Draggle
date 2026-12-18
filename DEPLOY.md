# Deploying Draggle

GitHub is the source of truth. Do not upload files by FTP; changes made on the server are overwritten by the next deploy.

## How it works

- **Deploy workflow** (`.github/workflows/deploy.yml`) copies the repo to the Fasthosts web space over SSH with rsync.
  - It deploys to `htdocs/` (draggle.app). There is no staging site; while the rebuild is in progress the new app lives in its own subfolder of the live site.
  - Run it by hand: Actions > Deploy > Run workflow. "Dry run" is on by default and only lists what would change. Untick it to deploy.
  - Pushes to `main` deploy automatically once the `AUTO_DEPLOY` repository variable is set to `true` (Settings > Secrets and variables > Actions > Variables).
  - Files listed in `.deployignore` are never uploaded. rsync does not delete files on the server.
- **Backup workflow** (`.github/workflows/backup.yml`) runs every night at 03:15 UTC (or by hand). It calls `backup.php` with a token from the server's `config.php`; `backup.php` writes a gzipped SQL dump to `~/backups` on the web space (outside the web root) and keeps 30 days. The host blocks SSH tunnels and has no `mysqldump`, which is why the dump runs in PHP.

## Server setup

- `htdocs/` needs a `config.php` (copy `config.sample.php`). It holds the database settings and admin email and is never committed.
- SSH: `ssh.draggle.app`, port 1022. The GitHub deploy key is in the `DEPLOY_SSH_KEY` repository secret; its public half is in `~/.ssh/authorized_keys` on the server, labelled `github-actions-deploy@draggle`.

## Rolling back

Re-run the Deploy workflow on an earlier commit (Actions > Deploy > Run workflow > choose the branch or tag), or revert the commit on `main` and deploy again.
