# Overview

For owners and managers. This page explains what the product does, why it is safe, and what your team must decide before launch.

## What it is

A ready-made dashboard and the system behind it. It already handles the people side of a business app: who can sign in, what each person may do, and a record of what happened. Your developers then add the features that are specific to your business.

## What it does

- **People and roles.** Add people, give each a role, and limit what each role can do.
- **Sign-in.** Email and password, passkeys, or Google and Facebook. People can also sign up themselves, and an administrator approves them.
- **Two-step verification.** A second check after the password, such as a code or an approval on another device.
- **Records.** A plain list of who changed what, plus detailed technical records.
- **Notifications.** A bell inside the app, plus email and text messages.
- **Single sign-on.** Your other apps can let people sign in through this one.
- **Switches and system tools.** Turn a feature off while you fix it, put the app in maintenance mode, and plan updates with notices to people.

## Why it is safe

**If someone steals a password**

1. A thief who has only the password cannot finish a sign-in for anyone who set up two-step verification. They also need a code or an approval.
2. Important actions, such as changing a password or ending someone's sign-in, ask for a check again, even in a session that is already open. This is on by default.
3. When someone signs in from a device the system has not seen, the owner gets an email and a message in the bell. They can block that device.
4. The owner can sign out every other device. Changing a password signs the person out everywhere.
5. After 5 wrong passwords an account is locked for 15 minutes (the default).

By default, sign-in does **not** require a second step for people who have not set one up. Turn on **Required** for signing in if you want everyone covered. See [Settings and records](settings-and-records.md).

**What the records can answer**

- Who changed this person's role, and what was it before?
- Who turned a setting off, when, and from which device?
- Who signed in, and who failed to?
- Who approved a lost-phone recovery?

Nobody can edit or delete these records from the app. They are removed only when they get old (365 days for changes and 90 days for technical records, by default; you can change both).

## What is included, and what is not

Included: everything in the list above, ready to use.

Not included:

- Your own features. Developers build them on top.
- Email and text message sending. Someone must connect a provider. Text messages go only to countries that are allowed (by default, the Philippines).
- A mobile app.
- The place shown for a device. It is blank or "Local network" unless the team sets up a place lookup.

## What your team must decide before launch

1. **Who runs it.** Someone must run the servers and keep them updated. See [Go live](../build/go-live.md).
2. **Who the first administrators are.** Use more than one, so that recovery requests and approvals never wait on one person.
3. **Who may sign up.** Only people you add, or anyone who asks and then gets approved.
4. **How strict two-step verification is.** Required at sign-in for everyone, or only for people who set it up. Which methods you allow.
5. **How long a trusted device stays trusted.** The default is 7 days. Set 0 to turn the option off.
6. **How long records are kept.** Check the defaults against your own rules.
7. **Which roles exist.** Start with the built-in ones, and add custom roles only when needed.
8. **Name, color and logo** of the app and its emails.

Next: [Managing people](managing-people.md) for administrators, or [Using the app](using-the-app.md) for everyone else.
