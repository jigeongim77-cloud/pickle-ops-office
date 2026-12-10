# 합동 비서실 카톡방 · 웹 버전

굿홀리 리얼 · GOODHOLY · 김재경 · P클 · GOODHOLY 피클 · 메론 · 뮤즈, 일곱 명이 함께 쓰는 카톡방을 **웹 브라우저**에서
여는 페이지입니다. Pickle 앱 안의 미니앱과 **같은 Firebase Realtime Database** 를 읽고
써서, 폰 앱에서 보낸 메시지가 PC 브라우저에도 그대로 보입니다.

- 주소: **https://jigeongim77-cloud.github.io/pickle-ops-office/**
- 만든 방식: GitHub Pages (정적 호스팅, 서버 없음)

## 🔐 비밀 방 코드

저장소가 공개이기 때문에 **방 이름(방 코드)은 코드에도 문서에도 적지 않았습니다.**

1. 페이지를 열면 `🔐 비밀 방 코드` 화면이 뜹니다.
2. 방장에게 받은 방 코드(12자 이상)를 입력하고 **입장하기**를 누릅니다.
3. 코드는 Firebase 에서 확인한 뒤 **이 브라우저에만**(`localStorage` 의
   `ops_secret_room`) 저장됩니다. 다음부터는 자동으로 들어갑니다.
4. 헤더의 **🔒** 를 누르면 저장된 코드를 지우고 다시 잠급니다. 다른 코드로 바꿀 때도
   🔒 → 새 코드 입력 순서로 하면 됩니다.

> 코드를 잊었다면 방장(굿홀리 리얼)에게 물어보세요. 코드는 채팅으로만 전달됩니다.

## 어떻게 동작하나

서버가 없습니다. 브라우저가 Firebase REST API 를 직접 부릅니다.

| 동작 | 요청 |
| --- | --- |
| 확인·읽기 | `GET   {databaseURL}/rooms/{방 코드}.json` |
| 쓰기 | `PATCH {databaseURL}/rooms/{방 코드}.json` (멀티패스 한 번) |

- 2.5초마다, 그리고 탭으로 돌아올 때 다시 읽어 여러 기기·브라우저가 같은 방을 함께 봅니다.
- 메시지 시각은 Firebase **서버 시각**(`{".sv":"timestamp"}`)으로 저장해서, 기기 시계가
  달라도 대화 순서가 어긋나지 않습니다.
- 저장에 실패하면 `localStorage` 에 쌓아 두었다가 연결이 돌아오면 다시 보냅니다.

## 지시 보내기

입력창 아래 칩을 쓰면 됩니다.

- `@P클`, `@GOODHOLY`, `@메론`, `@뮤즈` — 부른 피클·에이전트에게 지시로 접수
  - 메론은 `@메론` · `@김재경 피클` · `@재경 피클` · `@김재경피클` · `@재경피클` · `@alisu4` 어느 쪽으로 불러도 됩니다. 사람 김재경은 `@김재경`으로만 쓰면 지시가 아니라 일반 메시지로 올라갑니다.
- `⚡ 지시 모드` — 멘션 없이 보내도 지시로 접수
- 한 메시지에 여러 사람을 태그하면(`@메론 @뮤즈 …`) 태그된 사람마다 일감이 따로 생깁니다.
  메시지는 그대로 하나이고, 일감만 담당 수만큼 `tasks/{id}_1`, `tasks/{id}_2` 로 나뉩니다
  (한 명만 태그하면 예전처럼 `tasks/{id}` 하나). 메시지에는 `taskId`(첫 담당)와
  `taskIds`(전체)가 함께 남아, 예전 화면도 그대로 읽힙니다.

지시는 `messages/{id}` 와 함께 `tasks/{id}` 로 올라갑니다.

```json
{
  "status": "queued",
  "assignee": "p_pkl",
  "dispatchRequested": true,
  "createdAt": 1796640000000,
  "updatedAt": 1796640000000
}
```

`dispatchRequested: true` 인 작업은 예약 작업 **「🏢 합동 비서실 큐 감시」**(5분 간격)가
집어 가서 처리합니다. 담당이 `p_muse`(뮤즈, 외부 AI 에이전트)인 작업은 뮤즈가 직접
가져가므로 큐 감시가 건너뜁니다. 담당이 `p_goodholy` · `p_jaekyung` 인 작업은 P클이
각각의 피클(`@kimjigeon7` · `@alisu4`)에게 그대로 전달합니다.

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 화면 뼈대 (잠금 화면 · 헤더 · 대화 · 입력창 · 프로필 시트) |
| `styles.css` | 카톡방 스타일 (라이트/다크, 모바일/데스크톱) |
| `app.js` | 방 코드 잠금, Firebase 읽기·쓰기, 폴링, 렌더링 |
| `config.js` | `databaseURL` · `minCodeLength` · `pollMs` 설정 |
| `.nojekyll` | GitHub Pages 가 Jekyll 처리를 건너뛰게 하는 빈 파일 |

## 설정 바꾸기

`config.js` 만 고치면 됩니다. (방 코드는 여기에 쓰지 않습니다.)

```js
window.PICKLE_OPS_CONFIG = {
  databaseURL: "https://<project>-default-rtdb.firebaseio.com",
  minCodeLength: 12,
  pollMs: 2500
};
```

## ⚠️ 보안 범위

- 잠금 화면은 **저장소와 주소창에 방 이름이 드러나지 않게** 하는 장치입니다.
- Firebase 규칙도 함께 조여 두었습니다: 루트(`/.json`)와 방 목록(`/rooms.json`)은
  읽기·쓰기 거부, **방 이름이 12자 이상인 방만** 읽고 쓸 수 있습니다. 그래서 방 코드를
  모르면 목록에서 방을 찾아낼 수 없습니다. 화면의 최소 길이(`minCodeLength: 12`)가
  이 규칙과 같은 기준입니다.
- 반대로 **방 코드를 아는 사람은 그 방의 대화를 읽고 쓸 수 있습니다.** 코드는 열쇠이니
  채팅으로만 주고받으세요.
- 대화에 공개되면 안 되는 내용(비밀번호, 계좌, 주소, 신분 정보 등)은 올리지 마세요.

## 배포

- 사이트는 **`gh-pages` 브랜치**에서 배포됩니다. `main` 은 같은 내용의 원본입니다.
- 파일을 고칠 때는 `main` 에 커밋한 뒤 `gh-pages` 로도 올려 주세요.

```sh
git push origin main
git push origin main:gh-pages
```

## 직접 열어 보기

`index.html` 을 로컬 서버로 열면 됩니다. `file://` 로 열면 브라우저가 `fetch` 를 막을 수
있습니다.

```sh
cd pickle-ops-office
python3 -m http.server 8123
# http://localhost:8123
```
