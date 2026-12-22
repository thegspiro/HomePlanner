# Connecting Vikunja

Each adult in the house connects their own Vikunja account, on the same server or
on different ones. Everything is set on the Keeper's Desk, under **Connections**
(`/admin#connections`), with no restart.

This release saves the connections and the project choices. Moving tasks between
the two comes in the next ones, and uses what you choose here.

## Before you start

- **Vikunja 2.4.0 or newer.** The planner uses Vikunja's
  [API v2](https://vikunja.io/docs/api-v2), which older versions do not have.
- **`BURROW_SECRET_KEY` in `.env`.** Tokens are stored encrypted under it. If it
  is already set, keep it: changing it means every key saved on the page has to be
  entered again. To make one:

  ```bash
  openssl rand -base64 32
  ```

  Add it to `.env` as `BURROW_SECRET_KEY=<the key>` and recreate the container.
- **An address the planner's server can reach.** From inside Docker, `localhost` is
  the planner's own container, so use the server's LAN address or name, such as
  `http://192.168.1.20:3456`. An address that redirects is refused, so if Vikunja
  moves `http` to `https`, enter the `https` one.

## 1. Make a token

Do this once for each person, **signed in to Vikunja as that person**.

1. On the planner, open **Connections**, choose **Connect <name>'s Vikunja** and
   enter the address.
2. Select **Open that page with these permissions ticked**. It opens Vikunja's own
   **Settings → API Tokens**. If the boxes are not ticked for you, tick these:

   | Group | Permissions |
   |---|---|
   | tasks | read all, read one, create, update, delete |
   | projects | read all, read one |
   | tasks assignees | create |
   | other | user |

3. Pick when it expires. When it does, that person's card says it needs a token,
   and you enter a new one with **Enter the token again**.
4. Copy the token. It starts with `tk_`, and Vikunja shows it once.

## 2. Enter it and choose projects

Paste the token and select **Next: choose projects**. The planner checks the token
with Vikunja first and names any permission it lacks.

Tick the projects whose tasks should show, and pick the one new tasks go to. A
project that is not ticked never shows in the planner. Any parent who can open the
Connections page can also open this list, so they can see the names of every
project that account can read.

## Changing or removing it

- **Choose projects** and **Edit** change it later. Moving to another server needs
  the token again, and a different account or a different Vikunja starts with nothing ticked.
- **Remove** forgets the token and the choices. No task is deleted on either side.
- The nightly export carries the address, the account name and the choices, never
  the token. After a restore, each person's token is entered again.

## If it does not work

| The card says | What to do |
|---|---|
| Vikunja could not be reached | Check the address from the planner's server: `curl http://<address>/api/v2/info` |
| Not as Vikunja 2.4 or newer | Update Vikunja, or remove anything after the host that is not part of its address |
| Vikunja refused the token | It expired or was deleted. Make a new one |
| It needs more permissions | Make a new token with the ones it names |
| That token belongs to an account already used here | You were signed in to Vikunja as the other person. Sign in as this one and make another |
