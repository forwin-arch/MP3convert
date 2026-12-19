const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} = require("@firebase/rules-unit-testing");
const { doc, getDoc, setDoc } = require("firebase/firestore");

let testEnvironment;

test.before(async () => {
  testEnvironment = await initializeTestEnvironment({
    projectId: "demo-subly",
    firestore: {
      host: "127.0.0.1",
      port: 8080,
      rules: fs.readFileSync(path.join(__dirname, "..", "..", "firestore.rules"), "utf8")
    }
  });
});

test.after(async () => {
  if (testEnvironment) await testEnvironment.cleanup();
});

test("account document reads are UID-scoped and client writes are blocked", async () => {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users/user-a"), { balance: 100 });
    await setDoc(doc(context.firestore(), "users/user-b"), { balance: 100 });
  });

  const ownerDb = testEnvironment.authenticatedContext("user-a").firestore();
  const otherDb = testEnvironment.authenticatedContext("user-b").firestore();
  await assertSucceeds(getDoc(doc(ownerDb, "users/user-a")));
  await assertFails(getDoc(doc(otherDb, "users/user-a")));
  await assertFails(setDoc(doc(ownerDb, "users/user-a"), { balance: 1000000 }));
});

test("provider secrets and selection metadata deny all client access", async () => {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), "users/user-a/providerCredentials/credential-a"), {
      provider: "gemini",
      apiKey: "test-secret-key"
    });
    await setDoc(doc(context.firestore(), "users/user-a/providerSelections/gemini"), {
      credentialId: "credential-a"
    });
  });

  const ownerDb = testEnvironment.authenticatedContext("user-a").firestore();
  const otherDb = testEnvironment.authenticatedContext("user-b").firestore();
  const unauthenticatedDb = testEnvironment.unauthenticatedContext().firestore();
  const credentialPath = "users/user-a/providerCredentials/credential-a";
  const selectionPath = "users/user-a/providerSelections/gemini";
  await assertFails(getDoc(doc(ownerDb, credentialPath)));
  await assertFails(getDoc(doc(otherDb, credentialPath)));
  await assertFails(getDoc(doc(unauthenticatedDb, credentialPath)));
  await assertFails(setDoc(doc(ownerDb, credentialPath), { apiKey: "attacker-write" }));
  await assertFails(getDoc(doc(ownerDb, selectionPath)));
  await assertFails(setDoc(doc(ownerDb, selectionPath), { credentialId: "other" }));
});