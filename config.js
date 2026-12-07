/* ============================================================================
   합동 비서실 · 카톡방 (웹 버전) — 설정
   ----------------------------------------------------------------------------
   이 페이지는 GitHub Pages 같은 정적 호스팅에서 그대로 열립니다. 서버 없이
   브라우저가 Firebase Realtime Database 의 rooms/{방 코드} 를 직접 읽고 씁니다.

   ▶ 방 코드(room)는 여기에 적지 않습니다. 저장소가 공개라서, 코드는 화면에서
     한 번 입력해 이 브라우저(localStorage · ops_secret_room)에만 남깁니다.

   · databaseURL  : 데이터가 있는 Firebase Realtime Database 주소
   · minCodeLength: 방 코드 최소 길이(문자). 이보다 짧으면 입장 화면에서 막힙니다.
   · pollMs       : 화면이 Firebase 를 다시 읽는 간격(밀리초)

   주의: 이 DB 는 규칙이 공개(읽기·쓰기 허용)입니다. 화면의 코드 잠금은 저장소와
   주소창에 방 이름이 드러나지 않게 하는 장치일 뿐, DB 자체를 잠그지는 못합니다.
   ========================================================================== */

window.PICKLE_OPS_CONFIG = {
  databaseURL: "https://pickle-ops-office-default-rtdb.firebaseio.com",

  room: "",
  seedDemo: false,

  minCodeLength: 12,
  pollMs: 2500
};
