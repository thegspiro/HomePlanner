# Kids switch: design

Approved by Gabriel on 2026-12-21.

**Why.** A house with no children has features only children can use: the wall's
task card, Koin, Zone Mode and the daily Remembrall task. They are repurposed for
the adults until there are children, and nothing is removed.

**What.** The stored but unused house setting `kids` (`on` by default) becomes a
switch on the Keeper's Desk, House tab. Off means every enabled person who is not a
guest takes part, and wording is neutral. On is the shipped behaviour, unchanged.

| Feature | Kids off |
|---|---|
| Wall task board | Everyone; own PIN opens own list |
| Koin | Anyone switched on earns. Redeeming completes in one tap on a phone; at the wall it holds the Koin and is finished on a phone |
| Zone Mode | Everyone with a zone task; neutral built-in lines; lines the house rewrote are kept |
| Remembrall task | Everyone who is a member of a deck |
| Wording | Real names and neutral words |
| Sample map rooms | Guest Room, Office, Hobby Room, only where the sample label is still in use |

**Rules.** The switch says who takes part and never grants a Keeper's rights. No
schema change: `koin_phone_only` stays, and `house.md` already exports the setting.
Turning kids back on keeps every row; adults stop earning and leave the wall.

**Approaches.** One house switch (chosen: reversible, one place). Making adults
members (loses the Keeper role and keeps the kid wording). Separate adult modules
(two copies, history does not carry over).

**Stages**, each shippable alone: 1 switch, wall tasks, wording; 2 Koin; 3 Zone
Mode; 4 Remembrall task and map names. New or changed screens are mocked up first.
