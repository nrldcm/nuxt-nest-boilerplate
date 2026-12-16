# Settings and records

For administrators. Most of this is under **Settings** in the left menu. Only roles with the settings permission (the super admin by default) can change them. Others can look. Saving may ask you to confirm it is you.

## Feature switches

**Settings**, then **Features**. Each row is something people can use, such as **Sign-up**, **Google sign-in** or **SMS codes**. Switch one **Off** to stop people using it while you fix a problem. Nothing is deleted, and switching it back **On** restores it. Under each row, **When off:** says what people will notice.

1. Switch the feature **Off**.
2. Optionally fill in **Message people see** and **Expected back**. The date is only shown. It never turns the feature back on.
3. Choose **Save changes**, then confirm. It applies within about 10 seconds.

![The Features page with switches for Sign-up, Forgot password, Password sign-in and more.](images/settings-features.png)

If you turn off a sign-in code method, people who used it are moved to their next method.

## Maintenance mode

**Settings**, then **Maintenance**. Turn on **Maintenance mode** to show everyone a maintenance page, including people who are signed in. Only the roles listed under **Roles that can still use the system** can get in. Keep at least one role there, or nobody can use the app, you included. Write the **Message people see**. **Starts** and **Expected end** are optional. Choose **Save changes**, then **Turn on**.

## Sign-up and messages

**Settings**, then **Sign-up & messages**.

- **An administrator approves new accounts** and **People confirm their email first**.
- Messages: new-device emails, whether people can choose their own messages, the text sent on approval, and the master switches **In-app notifications**, **Email notifications** and **Text message notifications**.

To open or close sign-up itself, use the **Sign-up** switch under **Features**.

## Two-step verification rules

**Settings**, then **Two-step verification**. There are two checks, each with its own rules:

- **Signing in.** **Required** is off by default. Anyone who has set up a method is asked anyway. Turn **Required** on to make everyone set one up.
- **Sensitive actions.** Changing a password or account details, ending someone's sign-in, changing settings and similar. **Required** is on by default.

Under **Allowed methods**, the list is the order methods are tried, from the top. People can use only these. Anyone can choose their own order in their profile. Use the arrows to move a method, **X** to remove it and **Add** to bring one back. At least one must remain.

![The Two-step verification settings with Signing in not required and the list of allowed methods.](images/settings-two-step.png)

**Remember trusted devices** is the number of days (0 to 90) a person can skip the sign-in code on a device they trust. 0 turns it off. Click **Save policy**.

## Audit trail, Audit logs and Request logs

All three are under **Audit** in the left menu. They answer different questions.

| Page | Use it to answer | Looks like |
| --- | --- | --- |
| **Audit trail** | Who changed what? | One plain sentence per change, with a before and after |
| **Audit logs** | What happened, including sign-ins and failed tries? | Raw events with technical details |
| **Request logs** | What did the system receive and answer? | Every request, for developers |

### Find out who changed something

1. Open **Audit trail**. The newest changes come first.
2. In **Person**, type part of a name or email. It matches the person who did the change and the person it was done to.
3. Narrow it with **Kind of change**, **What happened**, **Result** and the **From** and **Until** dates.
4. Read the sentence, for example "Super Admin created Carlo Reyes's account". The table below it shows **What changed**, **Before** and **After**.

![The Audit trail with entries showing who created two accounts and the before and after of each field.](images/audit-trail.png)

**Result** can be **Done**, **Not allowed** (someone tried and was refused) or **Did not work**. A secret, such as a password, shows only that it changed.

For sign-ins and other security events, use **Audit logs**. Its filters ask for technical values such as an action name (for example `users:update`) or a person's ID. They are easier for a developer than for most people.

### How long records are kept

**Settings**, then **Data retention**. The **Audit trail** is kept 365 days by default. **Audit logs and request logs** are kept 90 days. Choose a number of days between 90 and 3650, or switch on **Keep forever**, then **Save retention**. Older entries are deleted automatically, a little at a time. Nothing newer than 90 days is ever deleted. This change asks you to confirm it is you, and is itself recorded in the Audit trail.

## Planned activities

Plan an update, maintenance, a feature being off, or an announcement ahead of time. People are told in plain words, with reminders, and the banner at the top of every page counts down.

1. Open **Planned activities**. It is under **System console** if the console is on, otherwise in the left menu.
2. Choose **Plan an activity** and pick the type: **Update**, **Maintenance**, **Turn features off**, **Restart**, **Settings change** or **Announcement**. **Restart** and **Settings change** need the System console.
3. Fill in **Name**, **Starts**, and **Ends** where it asks. Choose **Who is told** and **What people will notice**.
4. Check the preview of the messages, then choose **Plan it**.

You can change or cancel an activity until it starts.

## System console

Only for the developer role, and **off by default**. A super admin cannot open it, but can give the developer role to another person. When turned on by whoever runs the servers, it lets them change settings that otherwise live in files, see the history, restore an older version, and restart servers. It has tabs for **Configuration**, **History**, **Servers** and **Planned activities**. If it is off, the page says how to turn it on, which is for the person who runs the servers.

## Connect another app with single sign-on

Let one of your other apps sign people in through this one. A developer needs the address and keys. You register the app.

1. Open **Single sign-on** and choose **Register app**.
2. Choose the **Type**: **Server-side app (has a secret)** or **Browser or mobile app (PKCE only)**.
3. Fill in **Name** and **Redirect URIs** (where the app receives people after sign-in, one per line, exactly as the developer gives them).
4. Choose **Allowed scopes** (below), then **Register app**.
5. Copy the secret now. It is shown only once. Give it to the developer to keep on the app's server.

Registering, replacing a secret (**Rotate secret**, which stops the old one at once) or removing an app asks you to confirm it is you. An app that is not **Enabled** cannot sign anyone in.

### What each scope lets the app do

| Scope | The app can |
| --- | --- |
| `openid` | Sign the person in. Always needed. |
| `profile` | See their name |
| `email` | See their email address |
| `roles` | See their role names |
| `offline_access` | Keep them signed in without asking again (a refresh token) |
| `api` | Call this system's API as that person. It works only if whoever runs the servers has allowed apps to do this. |
| `notifications` | Put messages in that person's notification bell |

Give an app only the scopes it needs.

Back to [the documentation home](../README.md).
