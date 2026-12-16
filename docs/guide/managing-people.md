# Managing people

For administrators. What you see depends on your role. If a menu item below is missing, you do not have that permission. Ask a super admin.

## Add a person

1. Open **Users** and choose **New user**.
2. Fill in **First name**, **Last name**, **Email** and **Initial password**. **Department** and **Roles** are optional. With no role, the person gets **user**.
3. Leave **Status** as **Active** so they can sign in at once.
4. Choose **Create user**.

![The Users list showing four people with their department, role and status.](images/users-list.png)

Tell the person their password in a private way. Nothing forces a change at first sign-in, so ask them to change it (see [Using the app](using-the-app.md#change-your-password)).

Open a person to change their name, email, department or roles. You can only give roles below your own level.

## Approve people who signed up

Open **Sign-up approvals**. Each row is someone who asked for an account.

1. Choose **Approve** on their row.
2. Pick at least one role. Add a **Department** if you like.
3. Choose **Approve account**. They get an email and can sign in.

To say no, choose **Reject**, add an optional **Reason** (it goes in the email), then **Reject request**.

If approval fails with "has not confirmed their email yet", wait. They must click the link in their email first.

## Roles and permissions

A **permission** is one thing a person may do, such as `users:read`. A **role** is a named set of permissions. A **level** is the rank of a role. You can only give out or change roles below your own level.

Built-in roles (they cannot be changed):

| Role | Level | In short |
| --- | --- | --- |
| super_admin | 1000 | Everything except the system tools |
| developer | 900 | The only role with the system tools (System console, planned activities). Also reads records |
| admin | 500 | Manages people below its level, reads records |
| auditor | 300 | Read-only: people and records |
| manager | 200 | Manages the people in its own department |
| user | 100 | Reads and edits their own profile |

To make your own role, open **Roles**, choose **New role**, then add permissions under **Grants** and choose **Save grants**. **Add a limit** makes a permission count only sometimes, for example only for records of the person's own department. You choose it from lists, the same way as in an access policy below. The **Permissions** page lists every permission and which ones you hold.

## Access policies

Roles say what people **may** do. A policy adds a rule on top, and a matching **Block** always wins over anything a role allows.

Three everyday examples that ship with the app (switched off, except the first):

- **Nobody changes the built-in roles** (`protect-system-roles`, on). Even a super admin cannot edit them.
- **Deleting people only on weekdays in office hours** (`deletes-during-business-hours`, off).
- **People management only from the office network** (`user-admin-from-private-network-only`, off).

### Make a rule

You choose everything from lists. There is nothing to write in code.

1. Open **Access policies**, then **New policy**.
2. Choose what the rule does. **Block** stops everyone, also a super admin. **Allow** opens the actions to everyone who matches, whatever their role.
3. Choose the actions, for example **Delete users**. You can search.
4. Say when. Choose a ready-made rule, such as **Only during office hours**, and change the days or times. Or choose **Add a condition** and pick what to check: something about the person, about the record, or the time and place.
5. Read **In plain words**. It says the whole rule in one sentence. If the sentence is right, the rule is right.
6. Give it a name and choose **Create policy**. Switch off **Turned on** first if you want to try it in the simulator before it counts.

![The form for a new rule: block deleting users unless it is Monday to Friday between 09:00 and 18:00, with the rule written in plain words at the bottom.](images/policy-form.png)

Good to know:

- **when** or **unless**: "Block *unless* it is office hours" means it works only during office hours.
- **all** or **any**: with **all**, every line must be true. With **any**, one is enough.
- Days and times follow the clock of your organization. The form shows which time zone that is.
- A rule can be too detailed for the form. It then shows as text and is kept exactly as it is. A developer can help you change it.

### Check a rule with the simulator

Open **Access policies**, then **Simulate**. It answers "would this person be allowed to do this?" without changing anything.

1. Choose the person under **Evaluate as**.
2. Choose an **Action**, such as **Update user profile fields**.
3. Under **Resource**, describe what they act on. For example, choose **Custom attributes** and type `{"department": "sales"}`.
4. To try another moment, choose a **Time of day** and a **Day**. Left empty, it uses now.
5. Choose **Simulate**.

![The policy simulator showing Maria Santos allowed to update a record in the sales department, granted by the manager role.](images/policy-simulator.png)

The answer is **Allowed** or **Denied**, plus a reason: `granted`, `no-matching-grant` (no role allows it), `denied-by-policy` (a Block rule matched) or `conditional` (it depends on the record). **Granted by** and **Denied by** name the role or policy. In the example, a manager in sales may update a sales record. With `{"department": "finance"}` the same person is **Denied**.

## Suspend, unlock and sign someone out

Open **Users**, then the three dots on a row (or on the person's page).

| Choose | What happens |
| --- | --- |
| **Suspend** | They are signed out and cannot sign in until you choose **Activate**. |
| **Unlock account** | Clears the pause that follows too many wrong passwords. Shown only when they are locked. |
| **Revoke sessions** | Signs them out on every device. They can sign in again. |
| **Reset password** | You set a new one. Their sessions end at once. |
| **Delete** | Cannot be undone. The email can be used again. |

You may be asked to confirm it is you first. To end only one sign-in, open the person and use **End session** in the **Sessions** list.

## Recovery requests

When someone has lost every way to pass the code step, they can choose **Lost access to all methods?** and write what happened. You see it under **Recovery requests**.

![The Recovery requests page with one open request from Liza Garcia and Approve and Reject buttons.](images/recovery-requests.png)

**Approve** removes all their two-step methods and signs them out everywhere. After that, someone who knows their password may get in with little more than that until the person sets methods up again. So be sure first.

How to be sure the request is really from that person:

1. Do not trust the screen alone. It shows a name, an email, when it was asked and their own words. Anyone who knows the password can write those words.
2. Contact the person another way that you already trust: in person, a phone number on file, or your company chat. Do not reply to a message that arrived with the request.
3. Ask something only they would know, and ask whether they sent the request. They also get an email about it.
4. If anything feels wrong, choose **Reject**. They can ask again.

Then choose **Approve and reset** (you will be asked to confirm it is you), or **Reject request**. They are told by email either way. Open requests run out after 7 days.

Next: [Settings and records](settings-and-records.md).
