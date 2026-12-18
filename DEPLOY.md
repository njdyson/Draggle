# Deploying Draggle

GitHub is the source of truth. Do not upload files by FTP; changes made on the server are overwritten by the next deploy.

## How it works

- **Deploy workflow** (`.github/workflows/deploy.yml`) copies the repo to the Fasthosts web space over SSH with rsync.
  - Production (`htdocs/`) deploys only when started by hand: Actions > Deploy > Run workflow > target `production`.
  - "Dry run" is on by default and only lists what would change. Untick it to deploy.
  - Pushes to `main` deploy to staging automatically once the `STAGING_PATH` repository variable is set.
  - Files listed in `.deployignore` are never uploaded. rsync does not delete files on the server.
- **Backup workflow** (`.github/workflows/backup.yml`) dumps the MySQL database every night at 03:15 UTC through an SSH tunnel and stores it in `~/backups` on the web space (outside the web root), keeping 30 days. It can also be run by hand.

## Server setup

- Each target folder needs its own `config.php` (copy `config.sample.php`). It holds the database settings and admin email and is never committed.
- SSH: `ssh.draggle.app`, port 1022. The GitHub deploy key is in the `DEPLOY_SSH_KEY` repository secret; its public half is in `~/.ssh/authorized_keys` on the server, labelled `github-actions-deploy@draggle`.

## Rolling back

Re-run the Deploy workflow on an earlier commit (Actions > Deploy > Run workflow > choose the branch or tag), or revert the commit on `main` and deploy again.
