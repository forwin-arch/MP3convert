const FIREBASE_SDK_VERSION = "11.10.0";

export async function initializeFirebaseClient() {
  const config = window.SUBLY_FIREBASE_CONFIG;
  if (!config || !config.apiKey || !config.authDomain || !config.projectId || !config.appId) {
    return {
      configured: false,
      message: "firebase-config.js에 Firebase 웹 앱 설정을 입력한 뒤 Google 로그인을 사용할 수 있습니다."
    };
  }

  const sdkUrl = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;
  const [appSdk, authSdk, functionsSdk] = await Promise.all([
    import(`${sdkUrl}/firebase-app.js`),
    import(`${sdkUrl}/firebase-auth.js`),
    import(`${sdkUrl}/firebase-functions.js`)
  ]);
  const app = appSdk.getApps().find((candidate) => candidate.options.projectId === config.projectId)
    || appSdk.initializeApp(config);
  if (config.appCheckSiteKey) {
    const appCheckSdk = await import(`${sdkUrl}/firebase-app-check.js`);
    appCheckSdk.initializeAppCheck(app, {
      provider: new appCheckSdk.ReCaptchaV3Provider(config.appCheckSiteKey),
      isTokenAutoRefreshEnabled: true
    });
  }
  const auth = authSdk.getAuth(app);
  const functions = functionsSdk.getFunctions(app, config.functionsRegion || "asia-northeast3");
  if (config.useEmulators) {
    authSdk.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    functionsSdk.connectFunctionsEmulator(functions, "127.0.0.1", 5001);
  }

  return {
    configured: true,
    onAuthStateChanged(callback) {
      return authSdk.onAuthStateChanged(auth, callback);
    },
    async signInWithGoogle() {
      const provider = new authSdk.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const result = await authSdk.signInWithPopup(auth, provider);
      return result.user;
    },
    signOut() {
      return authSdk.signOut(auth);
    },
    async call(functionName, data, options) {
      const callable = functionsSdk.httpsCallable(functions, functionName, options);
      const result = await callable(data);
      return result.data;
    }
  };
}