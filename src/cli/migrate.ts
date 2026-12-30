import { migrate } from '../platform/database/migrate.js';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error('MIGRATION_DATABASE_URL is not set');

const applied = await migrate(url, { firstOwnerEmail: process.env.FIRST_OWNER_EMAIL });
console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date');
