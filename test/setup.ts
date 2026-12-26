process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://riserquote:riserquote@localhost:5432/riserquote_test";
process.env.BASE_URL = "http://localhost:3000";
process.env.ANTHROPIC_API_KEY = "";
if (!new URL(process.env.DATABASE_URL).pathname.endsWith("_test")) throw new Error("Tests erase their database, so its name must end in _test.");
