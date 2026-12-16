/**
 * What is new, for the people who use the dashboard. Written in plain words about what they can do,
 * not about how it works. The technical list of changes is CHANGELOG.md; this one is not a copy of it.
 *
 * Add a release at the top when the version in package.json changes.
 */
export interface WhatsNewItem {
  icon: string
  title: string
  text: string
}

export interface WhatsNewSection {
  title: string
  items: WhatsNewItem[]
}

/** One line of the "At a glance" list: a short name and the fact. */
export interface WhatsNewSpec {
  label: string
  value: string
}

export interface WhatsNewRelease {
  version: string
  /** The day it came out, as YYYY-MM-DD. */
  date: string
  title: string
  summary: string
  /** The facts in short, shown above the sections. Numbers are the settings a new copy starts with. */
  specs?: WhatsNewSpec[]
  sections: WhatsNewSection[]
}

export const WHATS_NEW: WhatsNewRelease[] = [
  {
    version: '1.0.0',
    date: '2026-12-16',
    title: 'The first version',
    summary: 'A ready base for a new app: people, roles, safe sign-in, records and messages already work, so your team starts with your own features. New versions will list only what changed.',
    specs: [
      { label: 'Ways to sign in', value: 'Email and password, passkey, Google, Facebook' },
      { label: 'Ways to confirm it is you', value: '6: authenticator (the app on your phone or the code in the dashboard), passkey, approve on another device, email, text message, backup code' },
      { label: 'Ready-made roles', value: '6, from super admin to user, and as many of your own as you need' },
      { label: 'Passwords', value: 'At least 12 characters, with capital and small letters, a number and a symbol' },
      { label: 'Wrong passwords', value: 'Locked for 15 minutes after 5 tries' },
      { label: 'Sign-in codes', value: 'Work for 5 minutes' },
      { label: 'Trusted devices', value: 'Remembered for 7 days' },
      { label: 'Records', value: 'Changes kept for 365 days, requests for 90 days. You can change both' },
      { label: 'Messages', value: 'In the app, by email and by text message' },
      { label: 'Server log files', value: 'A new file every day, split into parts of 10 MB, kept for 14 days' },
      { label: 'Where your data is kept', value: 'PostgreSQL, MySQL or SQL Server: your choice' },
      { label: 'Looks', value: 'Light and dark, on computer, tablet and phone' }
    ],
    sections: [
      {
        title: 'Signing in',
        items: [
          {
            icon: 'i-lucide-log-in',
            title: 'Email and password',
            text: 'Sign in with your email and password. A quick check keeps automated sign-in attempts out.'
          },
          {
            icon: 'i-lucide-fingerprint',
            title: 'Passkeys',
            text: 'Sign in with your fingerprint, face or device PIN instead of a password. Add one in Profile & security.'
          },
          {
            icon: 'i-simple-icons-google',
            title: 'Google and Facebook',
            text: 'Sign in with your Google or Facebook account, or link one to your account from your profile.'
          },
          {
            icon: 'i-lucide-user-plus',
            title: 'Create an account',
            text: 'Sign up yourself. An administrator checks your account and gives you access, and you get a welcome email.'
          },
          {
            icon: 'i-lucide-key-round',
            title: 'Forgot your password',
            text: 'Get a link by email to set a new password. Signing in from other places stops at once.'
          },
          {
            icon: 'i-lucide-life-buoy',
            title: 'Lost all your verification methods',
            text: 'Ask an administrator to help you back into your account.'
          }
        ]
      },
      {
        title: 'Keeping your account safe',
        items: [
          {
            icon: 'i-lucide-shield-check',
            title: 'Two-step verification',
            text: 'Confirm it is you with a text message, an email code, an authenticator app, a backup code or a passkey. Choose which to use first, and have others ready if one does not arrive. If a check is required and nothing else works, a code goes to your verified email.'
          },
          {
            icon: 'i-lucide-shield-ellipsis',
            title: 'In-app authenticator',
            text: 'Turn it on in Profile & security to see a code next to the notification bell. Use it to sign in on another device, to confirm an important change, or to confirm something in an app connected to your account. A code works once, and never for the window that shows it.'
          },
          {
            icon: 'i-lucide-smartphone',
            title: 'Approve on another device',
            text: 'Approve a sign-in from a device where you are already signed in. Pick the number shown on the new device, or deny it, or block that device. The same works for important changes, and the request says what it is for, such as "Change your password".'
          },
          {
            icon: 'i-lucide-shield-alert',
            title: 'Extra check for important changes',
            text: 'Changing your password or other important settings asks you to confirm it is you, even when you are already signed in.'
          },
          {
            icon: 'i-lucide-laptop',
            title: 'Trusted devices',
            text: 'Choose to trust your own device, so you are not asked for a code every time. It ends after a few days, or when you change your password.'
          },
          {
            icon: 'i-lucide-ban',
            title: 'Block a device',
            text: 'Block a device you do not recognise. It is signed out and cannot sign in again, even with the right password.'
          },
          {
            icon: 'i-lucide-mail-warning',
            title: 'New sign-in alerts',
            text: 'Get an email when your account is used on a new device.'
          },
          {
            icon: 'i-lucide-eye',
            title: 'Show your password',
            text: 'See what you typed in any password box. New passwords must be typed, not pasted.'
          }
        ]
      },
      {
        title: 'Your account',
        items: [
          {
            icon: 'i-lucide-monitor-smartphone',
            title: 'Where you are signed in',
            text: 'See every place you are signed in, live: the device, browser, place and when it was last used. Sign one out, or all the others at once.'
          },
          {
            icon: 'i-lucide-monitor',
            title: 'Your devices',
            text: 'See the devices that used your account, where they were, and give them names you recognise.'
          },
          {
            icon: 'i-lucide-bell',
            title: 'Notifications',
            text: 'Important news about your account shows up in the bell, with the details. Mark notices as read, keep them aside, or delete them.'
          },
          {
            icon: 'i-lucide-sliders-horizontal',
            title: 'Your choices',
            text: 'Choose how you hear about things: in the app, by email or by text message.'
          },
          {
            icon: 'i-lucide-app-window',
            title: 'Other apps that use your account',
            text: 'An app you sign in to with your account here can ask you to confirm something ("<app name> asks you to confirm: ..."), and can leave a message in your bell with the app\'s name on it.'
          },
          {
            icon: 'i-lucide-mail',
            title: 'Emails that look the same',
            text: 'Every email from the system has one clean design, with your organization\'s name, color and logo.'
          }
        ]
      },
      {
        title: 'Planned work and outages',
        items: [
          {
            icon: 'i-lucide-calendar-clock',
            title: 'Notices before planned work',
            text: 'When something needs to be updated or paused, you are told ahead of time, reminded before it starts, and told when everything is back.'
          },
          {
            icon: 'i-lucide-wrench',
            title: 'Maintenance',
            text: 'During maintenance you see a short message and when it is expected to end.'
          },
          {
            icon: 'i-lucide-wifi-off',
            title: 'When the connection drops',
            text: 'If the connection is lost, you see it straight away, and the page picks up again by itself once it is back.'
          }
        ]
      },
      {
        title: 'For administrators',
        items: [
          {
            icon: 'i-lucide-users',
            title: 'People',
            text: 'Add, change, suspend and remove people, approve new sign-ups, and help people who lost their verification methods.'
          },
          {
            icon: 'i-lucide-key',
            title: 'Roles and access',
            text: 'Give people a role, and make your own roles when the ready-made ones do not fit.'
          },
          {
            icon: 'i-lucide-list-checks',
            title: 'Access rules without code',
            text: 'Make a rule by choosing from lists, such as "block deleting people outside office hours". You see it as a plain sentence, and you can test it before you rely on it.'
          },
          {
            icon: 'i-lucide-history',
            title: 'Audit trail',
            text: 'Read who changed what in plain words, with the old and new value of each change, who did it, when and from where. Filter by person, kind of change, result and dates. Secrets only show as "changed".'
          },
          {
            icon: 'i-lucide-scroll-text',
            title: 'Audit logs and request logs',
            text: 'See every security event, such as sign-ins and verification steps, and every request made to the system.'
          },
          {
            icon: 'i-lucide-hourglass',
            title: 'How long records are kept',
            text: 'Choose how long the audit trail, the audit logs and the request logs are kept, from 90 days up to 10 years, or forever. Older entries are then deleted for you, and never when they are newer than 90 days.'
          },
          {
            icon: 'i-lucide-toggle-right',
            title: 'Switch features on and off',
            text: 'Turn off a feature that has a problem, such as Facebook sign-in or text messages, with a short message for people while it is fixed.'
          },
          {
            icon: 'i-lucide-app-window',
            title: 'Single sign-on',
            text: 'Let your other apps sign people in with their account here, and see which app each sign-in is for.'
          }
        ]
      },
      {
        title: 'For developers',
        items: [
          {
            icon: 'i-lucide-terminal',
            title: 'System console',
            text: 'Change system settings from the app, see every earlier value and who changed it, and go back to an earlier version. Only the developer role can open it, not even the super admin.'
          },
          {
            icon: 'i-lucide-server',
            title: 'Restarts',
            text: 'Restart the servers from the app, one at a time, so people barely notice.'
          },
          {
            icon: 'i-lucide-calendar-plus',
            title: 'Planned activities',
            text: 'Plan an update, maintenance or a notice, see exactly what people will be told, and let them know in plain words.'
          },
          {
            icon: 'i-lucide-gauge',
            title: 'Fast lists and reports',
            text: 'Lists and reports can be read from a copy of your data, so saving stays quick even on busy days. If the copy is down, the original takes over.'
          },
          {
            icon: 'i-lucide-send',
            title: 'Messages that do not make you wait',
            text: 'Emails and texts are sent in the background. Sign-in codes go first, even while a notice to thousands of people is going out, and a message that fails is tried again.'
          },
          {
            icon: 'i-lucide-files',
            title: 'Log files that stay small',
            text: 'What the servers did is written to files, one set per day, split into parts that open quickly. Old files are deleted, and passwords and codes are never written.'
          }
        ]
      },
      {
        title: 'For teams that build on it',
        items: [
          {
            icon: 'i-lucide-rocket',
            title: 'Ready in a few minutes',
            text: 'One command sets everything up and another starts it, with a first administrator ready to sign in.'
          },
          {
            icon: 'i-lucide-puzzle',
            title: 'Add your own features',
            text: 'A step-by-step guide builds a first feature. What you add shows up by itself in the lists for permissions, roles and access rules.'
          },
          {
            icon: 'i-lucide-app-window',
            title: 'A sample app',
            text: 'A small app that signs in through this one, to copy from when you connect yours.'
          },
          {
            icon: 'i-lucide-waypoints',
            title: 'A front door for your other services',
            text: 'Put this in front of services you already have, so sign-in, access and records are handled in one place. A guide shows how.'
          },
          {
            icon: 'i-lucide-book-open',
            title: 'Guides for everyone',
            text: 'Plain guides for people who use and manage the app, and separate ones for people who build and run it.'
          },
          {
            icon: 'i-lucide-bot',
            title: 'Works with AI assistants',
            text: 'Your assistant gets clear notes about how things are built here, so it follows the same rules your team does.'
          },
          {
            icon: 'i-lucide-inbox',
            title: 'Codes and emails while you build',
            text: 'See the codes and links an email or text would carry, and preview every email with your own name, color and logo, without sending anything.'
          }
        ]
      }
    ]
  }
]

export function latestRelease(): WhatsNewRelease | undefined {
  return WHATS_NEW[0]
}
