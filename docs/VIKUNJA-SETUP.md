# Connecting Vikunja

Each adult in the house connects their own Vikunja account, on the same server or
on different ones. Everything is set on the Keeper's Desk, under **Connections**
(`/admin#connections`), with no restart.

Tasks from the projects you tick show in the planner, and finishing, renaming or
moving one on either side reaches the other. Tasks made in the
planner are copied to the project you choose for them.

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

Paste the token and select **Next: choose projects**, then **Start syncing**. The planner checks the token
with Vikunja first and names any permission it lacks.

Tick the projects whose tasks should show, and pick the one new tasks go to. A
project that is not ticked never shows in the planner. Any parent who can open the
Connections page can also open this list, so they can see the names of every
project that account can read.

## How tasks move

The planner asks Vikunja every two minutes, and moments after something changes in
the planner. Vikunja never needs to reach the planner.

- **Which day.** A task due today or earlier is on today. Tomorrow, Later and No date
  hold the rest. A Vikunja task with no due date is never on your day until you move it.
- **Shared projects.** A task assigned to one of you shows for that person. One
  assigned to nobody shows for each of you who ticked the project. It is one task, so
  either of you finishing it finishes it.
- **Both changed.** If a name or a date changed on both sides, the newer change wins.
  Different things changed on one task are both kept.
- **Repeating in Vikunja.** Ticking it here finishes that round, and it moves to the
  next date Vikunja gives it. If you make a task repeat in the planner instead, it
  follows the planner's schedule.
- **Deleting.** A task archived here goes to Vikunja's trash, where Vikunja can restore
  it. One deleted in Vikunja is archived here.
- **Tasks made in the planner.** Each connected adult gets their own copy, in the project
  they chose, assigned to them. Finishing yours finishes only yours. When a task takes
  turns, your copy is dated your next turn. A repeating task is one task in Vikunja, and
  its date moves on when it is done, so leave Vikunja's own repeat setting off for it.
  Deleting your copy in Vikunja takes you off the task; if you were the only one on it,
  it is archived. The first sync copies every task you still have to do.
- **Not copied.** Children's tasks, finished ones, and the Remembrall review.
- **Written down in both already?** If a task you made in that project has the same name
  and day as one of yours here, the two are joined instead of copied.
- **Read-only projects.** Changes made here stay here, and that task stops following
  Vikunja.
- Descriptions, labels, priorities, comments and subtask links stay in Vikunja and are
  never changed. Steps, points and streaks stay in the planner.
- Tasks finished more than 14 days ago are archived here. Their record is kept, and
  Vikunja keeps them finished.

## Changing or removing it

- **Choose projects** and **Edit** change it later. Moving to another server needs
  the token again, and a different account or a different Vikunja starts with nothing ticked.
- **Remove** forgets the token and the choices. No task is deleted on either side, and
  connecting the same account again carries on with the same tasks.
- The nightly export carries the address, the account name and the choices, never
  the token. After a restore, each person's token is entered again.

## If it does not work

| The card says | What to do |
|---|---|
| A project can no longer be read | It was deleted or is no longer shared. Its tasks stay in the planner. Untick it with **Choose projects** |
| Vikunja could not be reached | Check the address from the planner's server: `curl http://<address>/api/v2/info` |
| Not as Vikunja 2.4 or newer | Update Vikunja, or remove anything after the host that is not part of its address |
| Vikunja refused the token | It expired or was deleted. Make a new one |
| It needs more permissions | Make a new token with the ones it names |
| That token belongs to an account already used here | You were signed in to Vikunja as the other person. Sign in as this one and make another |
