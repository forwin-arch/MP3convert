# Subly — 영상 자막·번역 서비스

웹은 기존 짧은 영상 작업실을 유지하고, 별도 Native Android(Kotlin) 앱은 장시간 영상용으로 구성합니다. 두 클라이언트는 Firebase Authentication의 동일 UID, Firestore 계정 데이터, Cloud Functions 계약을 공유합니다.

## 구성 및 현재 범위

- `index.html`, `app.js`, `media-engine.js`: GitHub Pages 정적 웹. 웹 영상 파일은 브라우저에서 열고 오디오만 3분 안팎 구간으로 잘라 인증된 함수에 보냅니다. 2GB 이상 영상은 기존 브라우저 캡처 경로를 유지하며 장시간 용도는 Android 앱을 사용합니다.
- `firebase-client.js`: Google 로그인을 유지하고 Functions callable을 호출합니다. `firebase-config.js`의 Firebase 웹 설정은 프로젝트별로 채워야 합니다. 이 파일의 Firebase API key는 웹 SDK 공개 설정이지 공급자 API secret이 아닙니다.
- `functions/`: Gemini/OpenAI 음성 전사, Gemini/OpenAI/DeepL/Anthropic 텍스트 번역, 키 관리, 코인 원장, PayPal 주문·webhook을 처리합니다.
- `android-app/`: 별도 Kotlin 앱. SAF URI, Room 체크포인트, `MediaExtractor`/`MediaMuxer`, foreground WorkManager, 영상 자막 미리보기와 SRT 확정 후 내보내기를 사용합니다.

로그인만으로 공급자 키나 결제 수단을 가져오지 않습니다. 사용자가 Gemini/OpenAI/DeepL/Anthropic 키를 직접 등록해야 하며, 공급자 API 비용은 해당 키가 속한 공급자 계정에 청구됩니다. Subly 코인은 별도 서비스 이용량입니다.

## 로컬 웹 실행 및 Firebase 설정

PowerShell에서 `MP3convert` 폴더를 정적 서버로 실행하세요. ES 모듈과 브라우저 보안 제한 때문에 `index.html`을 직접 열지 말고 localhost를 사용합니다.

```powershell
python -m http.server 8000
```

Firebase Console에서 프로젝트를 만들고 다음을 설정합니다.

1. Authentication의 Google provider를 활성화하고 localhost와 배포 도메인을 Authorized domains에 추가합니다.
2. Firestore 기본 데이터베이스를 생성합니다.
3. Web 앱의 공개 설정에서 `apiKey`, `authDomain`, `projectId`, `appId`를 `firebase-config.js`에 입력합니다. Functions의 서울 region은 `asia-northeast3`입니다.
4. Google Cloud/Firebase App Check의 reCAPTCHA v3 site key를 만든 뒤 `appCheckSiteKey`를 넣습니다. Functions의 `ENFORCE_APP_CHECK=true`는 웹 App Check와 Android Play Integrity를 각각 구성한 다음에만 켜세요.
5. Firestore rules는 클라이언트의 공급자 키, 작업, 결제 주문, ledger 직접 읽기/쓰기를 거부합니다. 잔액·키 변경은 인증된 Functions만 합니다.

체크인된 `firebase-config.js`는 프로젝트별 Firebase 웹 설정을 포함합니다. 배포 도메인이 Authentication의 승인 도메인에 등록됐는지 확인하고, 이 공개 Firebase API key에 필요한 API 제한을 적용하세요. 공급자 API 키와 PayPal secret은 이 파일에 넣지 마세요.

## Cloud Functions 및 데이터 보호 설정

Cloud Functions 2세대는 Spark에서 배포할 수 없습니다. 배포 프로젝트에 Blaze 결제 계정을 연결하세요. 별도 VM은 필요 없지만 Functions 실행, Artifact Registry 저장소, Firestore 초과 사용, outbound network에 비용이 생길 수 있으며 예산 알림은 하드 지출 상한이 아닙니다. Spark Firestore 기본 무상량은 기본 DB 1개 기준 저장 1 GiB, 읽기 50,000회/일, 쓰기/삭제 각 20,000회/일, 외부 전송 10 GiB/월입니다. 실제 한도·가격은 [Firebase 요금](https://firebase.google.com/pricing)과 [Firestore 요금](https://firebase.google.com/docs/firestore/pricing)에서 배포 전에 확인하세요.

```powershell
Set-Location MP3convert\functions
Copy-Item .env.example .env
npm install
npm test
npm run lint
```

`.env`에서 `SUBLY_COINS_PER_MINUTE`를 반드시 양의 정수로 설정하세요. 기본 요금은 임의로 정하지 않았으며 설정이 비어 있으면 coin quote 생성이 실패 안전 상태로 중단됩니다. `PAYPAL_COIN_PACKAGES`에는 서버가 신뢰할 JSON 상품 목록을 넣습니다. 각 상품은 `id`, `label`, `amountMinor`, `coins`를 가지며 최대 8개입니다. `amountMinor`는 `PAYPAL_CURRENCY`의 최소 화폐 단위(예: USD cent, JPY/KRW whole unit)입니다. 화면이나 callable 요청에서 가격/coin 수량을 지정할 수 없습니다.

PayPal 예시 설정은 `.env.example`에 있습니다. `PAYPAL_MODE=sandbox`에서 시험하고 다음 secret은 Firebase Secrets Manager로 설정합니다.

```powershell
firebase functions:secrets:set PAYPAL_CLIENT_SECRET
firebase functions:secrets:set PAYPAL_WEBHOOK_ID
```

Firebase project를 선택한 뒤 `MP3convert`에서 다음을 실행합니다. Functions region을 바꾸면 `functions/src/index.js`, `firebase-config.js`, Android 앱의 `FirebaseFunctionClient.kt`가 같은 값인지 먼저 확인하세요. 기존 `us-central1` 함수가 있으면 새 리전의 함수가 정상 동작하는지 확인한 뒤에만 이전 함수를 정리합니다.

```powershell
firebase use --add
firebase deploy --only functions,firestore:rules
```

PayPal 가맹점 Webhook에 배포된 `paypalWebhook` HTTPS URL을 등록하고 `PAYMENT.CAPTURE.COMPLETED` 이벤트를 구독하세요. 단건 충전은 서버 생성 주문, PayPal 서버 캡처 결과, webhook 서명을 확인한 뒤에만 coin ledger에 지급합니다. PayPal Sandbox와 실결제는 별도 merchant credentials가 필요하며, 이 저장소의 mock test는 실제 PayPal 결제를 호출하지 않습니다.

Functions는 공급자 키 원문을 Firestore 사용자별 문서에 저장하고 키 문서의 클라이언트 직접 읽기/쓰기를 거부합니다. Firestore 기본 저장 암호화는 적용되지만 Cloud KMS envelope encryption은 초기 범위에 없습니다. Firebase 프로젝트 운영자와 Functions 코드는 키를 사용할 수 있으므로 신뢰 경계에 포함됩니다. 요청/응답/usage 로그에는 API 키, 오디오, 전체 자막을 기록하지 않도록 하며, 작업 구간 결과·usage/PayPal webhook은 `expireAt` 필드를 가집니다. 개인정보 보존을 위해 Firestore TTL policy를 배포 프로젝트에서 30일 `expireAt` 기준으로 구성하세요. Coin ledger와 사용자 잔액 변경은 보존·감사 기록이므로 TTL 대상이 아닙니다.

## AI 파이프라인 및 제한

음성 자막 생성과 텍스트 번역은 분리됩니다. Gemini `gemini-transcribe-1`은 단어 타임코드를 사용하며 임시 Files 업로드를 함수가 처리 후 삭제합니다. OpenAI 기본 음성 어댑터는 `gpt-4o-transcribe-diarize` diarized JSON 구간을 사용하고 `OPENAI_SPEECH_MODEL=whisper-1`로 verbose JSON 구간 응답 모델을 선택할 수 있습니다. diarization 모델은 공급자 지원 일정에 따라 교체가 필요할 수 있으므로 배포 전에 OpenAI 모델 문서를 확인하세요. 음성 키는 Gemini 또는 OpenAI만, 텍스트 번역 키는 네 공급자 중 선택합니다. 같은 언어이면 번역 호출을 생략하고 SRT 번호/타임코드를 공통 검증합니다.

Usage는 provider가 실제 응답한 `tokens`, `characters`, `audio_seconds`를 별도 단위로 보존합니다. 공급자가 값을 주지 않으면 추정하지 않습니다. Subly 과금은 입력된 오디오 구간의 실제 media duration을 서버 `music-metadata`로 분석하고, 전체 작업이 끝난 뒤 분 단위 올림으로 quote를 생성합니다. 사용자가 `confirmJobCharge`를 누른 경우에만 Firestore transaction으로 한 번 차감합니다. quote는 15분 뒤 만료되며, 잔액 부족/취소 시 SRT export가 잠깁니다. Provider API 요금은 결과 미리보기/취소와 무관하게 사용자의 개인 키 계정에 발생할 수 있습니다.

웹의 영상 전체를 서버에 업로드하지 않습니다. Functions는 오디오 구간에 5.5 MiB 원본 제한을 적용하고, 처리 결과/usage는 재시도와 멱등성 처리를 위해 사용자별 서버 작업에 임시 저장합니다. 서비스는 Cloud Functions 2세대 Node.js 22, 기본 region `asia-northeast3`(서울)로 구성되어 있습니다. Functions region 변경은 Firestore 데이터베이스 위치를 바꾸지 않습니다.

## PayPal 코인 충전

사용자는 충전 상품을 골라 PayPal 결제를 직접 시작하고 승인합니다. 서버가 PayPal 캡처 응답 또는 서명 검증된 `PAYMENT.CAPTURE.COMPLETED` webhook을 확인한 뒤, 검증된 상품 코인을 계정 잔액과 원장에 한 번만 자동 지급합니다. 결제수단을 저장하거나 잔액 임계치에 따라 사용자의 추가 승인 없이 결제하는 기능은 제공하지 않습니다. PayPal 거래 수수료는 coin 상품 가격과 별도입니다.

## Native Android 앱

`android-app/`은 Kotlin/Gradle 프로젝트이며 Unity를 쓰지 않습니다. Android Studio에서 이 폴더를 열고 Gradle JDK 17, Android SDK 35를 설치한 뒤 Gradle sync를 실행합니다. Firebase Android 앱을 등록하고 package name `com.subly.android`, 해당 APK 서명의 SHA-1/SHA-256, Google OAuth Web client ID를 맞춥니다. 빌드 설정 속성은 `FIREBASE_API_KEY`, `FIREBASE_APP_ID`, `FIREBASE_PROJECT_ID`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_WEB_CLIENT_ID`입니다. `SUBLY_WEB_URL`은 선택 설정입니다. `ENFORCE_APP_CHECK=true`일 때 `PlayIntegrityAppCheckProviderFactory`가 설치되므로 Google Play Integrity/Firebase App Check도 사전에 구성하세요.

Credential Manager에서 사용할 Google 자격 증명을 찾지 못하면 앱이 Google 계정 선택창으로 fallback합니다. 그래도 로그인이 안 되면 기기에 Google 계정이 추가되어 있는지, Firebase Authentication의 Google provider가 활성화되어 있는지, Firebase Android 앱에 현재 debug/release 서명 SHA 지문이 등록되어 있는지, `FIREBASE_WEB_CLIENT_ID`가 Android OAuth client가 아닌 **Web application OAuth client ID**인지 확인하세요. 테스트 APK의 SHA-1/SHA-256은 `apksigner verify --print-certs app-debug.apk`로 확인할 수 있습니다.

로그인 없이 시험할 때는 앱의 **기기 전용 Gemini 테스트 키** 입력란에 Gemini API 키를 저장할 수 있습니다. 키는 Android Keystore로 암호화해 기기에만 보관하며, 게스트 모드의 Gemini 직접 호출은 계정·코인·PayPal과 연결되지 않습니다. Gemini API 비용은 입력한 키의 소유자에게 청구되고 기기 키는 웹/다른 기기와 동기화되지 않습니다. 로그인된 계정 작업은 계속 Firebase Functions와 계정에 등록된 provider 키를 사용합니다.

APK는 SAF로 받은 URI에서 오디오 트랙을 `MediaExtractor`로 읽고 `MediaMuxer`로 AAC를 MP4 오디오 구간으로 다시 mux합니다. 영상 전체를 메모리에 올리거나 서버에 보내지 않고, 최대 4시간 및 제한된 오디오 구간 수(최대 480)를 허용합니다. 현재 native remux 입력은 AAC `audio/mp4a-latm`이며 다른 오디오 코덱의 `MediaCodec` 재인코딩 fallback은 아직 구현되지 않아 지원되지 않는 코덱은 오류로 안내합니다. 각 구간 파일은 최대 5.5 MiB이고 전송 후 지웁니다. 첫 구간 자막을 영상 overlay로 미리 보여 주는 것은 목표이며 3분 내 완료를 보장하지 않습니다. WorkManager foreground 알림과 Room checkpoint를 사용하지만 Android 제조사 battery 제한, OS job 정책, 사용자 강제종료/권한 철회에 따른 무중단 보장은 없습니다.

**코드 범위로 구현됨:** Google Auth UID, key metadata 선택, 비로그인 Gemini 테스트, SAF 영상 선택, AAC 오디오 분할, foreground worker, 부분 재개, local preview, 서버 quote/coin confirmation, confirmation 이후 SAF SRT export. **실환경 검증 전:** Firebase project values/서명 지문 등록, PayPal merchant credentials/approval, Android 실기기의 로그인·Gemini 호출·코덱·열/배터리 측정, APK 서명·스토어 배포. 디버그 APK 빌드와 Android unit test는 실행할 수 있지만 실기기 로그인 및 실제 Gemini 호출은 별도로 확인해야 합니다.

## 테스트

Functions mock tests는 provider 형식/usage 단위, SRT 타임코드 보존, provider 429 재시도, 100코인 지급, audio duration pricing, quote 만료/잔액 부족/멱등성, PayPal 주문/캡처/webhook signature/중복 ledger를 검증합니다. API 비용이 드는 Gemini/OpenAI/DeepL/Anthropic 실호출 및 실제 PayPal Sandbox 거래는 수행하지 않습니다.

```powershell
Set-Location MP3convert\functions
npm test
npm run lint
npm run test:rules
```

`test:rules`는 Firestore Emulator의 Java 21 런타임이 필요합니다. Emulator 테스트가 실행되지 않으면 Java 21 이상을 사용해 UID별 user doc 읽기, 직접 잔액 변경, 공급자 키/선택 문서 읽기·쓰기 차단을 확인하세요. `firestore.rules`는 `firebase deploy --only firestore:rules`로 배포합니다.

## GitHub Pages 웹 배포

저장소의 **Settings → Pages → Build and deployment → Source**를 **GitHub Actions**로 설정합니다. `main`에 push하거나 Actions에서 `Deploy MP3convert site`를 실행하면 정적 웹이 배포됩니다. GitHub Pages는 정적 호스팅만 제공하며 Functions/Firestore/PayPal secret은 별도로 Firebase에 배포해야 합니다.
