# 배포 절차

npm 패키지 `agent-harness-initializer`를 GitHub Actions(`.github/workflows/release.yml`)로 배포한다. 저장소에 npm 토큰을 두지 않고 trusted publishing(OIDC)을 쓰며, 출처 증명(provenance)은 자동으로 붙는다. Actions는 승인 대기 상태로 올리기만 하고, 관리자가 2FA로 승인해야 공개된다.

확인한 문서(2026-12-22): [trusted publishing](https://docs.npmjs.com/trusted-publishers), npm CLI의 `npm help trust`, `npm help stage`.

## 최초 1회 설정

trusted publisher는 npm에 이미 있는 패키지에만 설정할 수 있어, 첫 게시만 관리자 컴퓨터에서 직접 한다. 정식 `0.1.0`은 Actions로 배포할 수 있도록 시험판을 먼저 올린다. npm 계정에 2FA가 켜져 있어야 하고 npm 11.15 이상이 필요하다.

1. 최신 `main`에서 시험판을 게시한다. 마지막 줄은 버전 변경을 되돌린다.

   ```sh
   npm login
   npm ci
   npm version 0.1.0-rc.0 --no-git-tag-version
   npm publish --tag next
   git restore package.json package-lock.json
   ```

2. 이 저장소의 workflow를 등록한다.

   ```sh
   npm trust github agent-harness-initializer --repo zerotymer/agent-harness-initializer --file release.yml --allow-stage-publish
   ```

3. **2일 안에** 아래 절차로 `v0.1.0`을 배포한다. 새 설정은 2일 안에 첫 배포에 성공하지 못하면 만료되어 다시 만들어야 한다.
4. 배포가 확인되면 npm 패키지 설정의 Publishing access에서 "Require two-factor authentication and disallow tokens"를 선택한다.

## 배포할 때마다

1. PR로 `package.json`의 버전을 올려 병합한다(`npm version <버전> --no-git-tag-version`). `0.1.0`은 이미 설정되어 있다.
2. 병합된 `main`에서 태그를 push한다.

   ```sh
   git switch main && git pull
   git tag v0.1.0
   git push origin v0.1.0
   ```

3. Release workflow가 태그와 버전 일치, `main` 포함 여부, 전체 검사를 확인하고 npm에 올린다. 버전에 `-`가 있으면(`0.2.0-rc.0`) `next`, 아니면 `latest`로 올린다.
4. 승인한다. npmjs.com에서 하거나 CLI를 쓴다.

   ```sh
   npm stage list agent-harness-initializer
   npm stage approve <stage-id>
   ```

5. 빈 폴더에서 `npx agent-harness-initializer@latest`를 실행해 확인한다.

## 문제가 생기면

- **`ENEEDAUTH`:** trusted publisher의 저장소·workflow 파일 이름이 정확히 일치하는지(대소문자 포함), 설정이 만료되지 않았는지 확인한다. workflow 파일 이름을 바꾸면 다시 등록해야 한다.
- **검사 실패:** npm에는 아무것도 올라가지 않는다. 고쳐서 병합한 뒤 태그를 새 커밋에 다시 만든다.
- **잘못된 버전을 올림:** 승인 전이면 `npm stage reject <stage-id>`로 버린다. 공개한 버전은 덮어쓸 수 없으므로 새 버전을 배포하고, 필요하면 `npm deprecate`로 표시한다.
