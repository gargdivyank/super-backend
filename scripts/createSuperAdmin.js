const path = require('path');
const fs = require('fs');
const readline = require('readline');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const {
  findUserByEmail,
  createSuperAdmin,
  listSuperAdmins,
  normalizeEmail,
} = require('../repositories/userRepository');

function loadEnv() {
  const candidates = [
    path.resolve(__dirname, '../.env'),
    path.resolve(__dirname, '../config.env'),
  ];
  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
    }
  }
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (!token.startsWith('--')) continue;

    const eqIndex = token.indexOf('=');
    if (eqIndex !== -1) {
      const key = token.slice(2, eqIndex);
      args[key] = token.slice(eqIndex + 1);
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = 'true';
      }
    }
  }
  return args;
}

function printUsage() {
  console.log(`
Create a new Super Admin user (keeps all existing Super Admin accounts).

Usage:
  node scripts/createSuperAdmin.js --name "Full Name" --email "admin@domain.com" --password "YourPassword"
  npm run create-super-admin -- --name "Full Name" --email "admin@domain.com" --password "YourPassword"

Options:
  --name       Full name (min 2 characters)
  --email      Valid email address
  --password   Password (min 6 characters, stored bcrypt-hashed)
  --company    Company name (optional, defaults to "System Administration")
  --phone      Phone number (optional)
  -h, --help   Show this help message

If flags are omitted in a terminal, you will be prompted interactively.
`);
}

function promptQuestion(rl, question) {
  return new Promise((resolve) => rl.question(question, (ans) => resolve(ans.trim())));
}

const EMAIL_REGEX = /^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/;

async function run() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    process.exit(0);
  }

  loadEnv();

  if (!process.env.MONGODB_URI) {
    console.error('Error: MONGODB_URI is not set in .env or config.env.');
    process.exit(1);
  }

  let { name, email, password, company, phone } = args;

  if ((!name || !email || !password) && process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!name) name = await promptQuestion(rl, 'Super Admin Name: ');
      if (!email) email = await promptQuestion(rl, 'Super Admin Email: ');
      if (!password) password = await promptQuestion(rl, 'Password (min 6 chars): ');
      if (!company) company = await promptQuestion(rl, 'Company Name (default: System Administration): ');
      if (!phone) phone = await promptQuestion(rl, 'Phone (optional, press Enter to skip): ');
    } finally {
      rl.close();
    }
  }

  const normalizedEmail = normalizeEmail(email);
  if (!name || String(name).trim().length < 2) {
    console.error('Error: Name is required and must be at least 2 characters.');
    process.exit(1);
  }
  if (!normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
    console.error('Error: Please provide a valid email address.');
    process.exit(1);
  }
  if (!password || String(password).length < 6) {
    console.error('Error: Password is required and must be at least 6 characters.');
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGODB_URI, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });

  try {
    const existing = await findUserByEmail(normalizedEmail);
    if (existing) {
      console.error(`Error: A user with email "${normalizedEmail}" already exists (role: ${existing.role}).`);
      process.exitCode = 1;
      return;
    }

    const created = await createSuperAdmin({
      name,
      email: normalizedEmail,
      password,
      companyName: company || 'System Administration',
      phone,
    });

    const allSuperAdmins = await listSuperAdmins();

    console.log('\nNew Super Admin created successfully (hashed with bcrypt):');
    console.log({
      id: created._id.toString(),
      name: created.name,
      email: created.email,
      role: created.role,
      companyName: created.companyName,
      totalSuperAdmins: allSuperAdmins.length,
    });
  } finally {
    await mongoose.connection.close();
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error('Failed to create Super Admin:', err.message || err);
    process.exit(1);
  });
}

module.exports = { parseCliArgs };
