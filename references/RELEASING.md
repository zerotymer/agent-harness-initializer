# 배포 절차

패키지를 GitHub Actions(`.github/workflows/release.yml`)로 만들어 GitHub Releases에 올린다. npm 레지스트리에는 올리지 않으며 별도 계정이나 토큰이 필요 없다.

## 배포할 때마다

1. PR로 버전을 올려 병합한다. `0.1.0`은 이미 설정되어 있다.

   ```sh
   npm version <버전> --no-git-tag-version
   ```

   `README.md`의 실행 주소에 있는 버전 두 곳도 바꾼다. 맞지 않으면 테스트가 실패한다.

2. 병합된 `main`에서 태그를 push한다.

   ```sh
   git switch main && git pull
   git tag v0.1.0
   git push origin v0.1.0
   ```

3. Release workflow가 태그와 버전 일치, `main` 포함 여부, 전체 검사를 확인하고 release를 만든다. 버전에 `-`가 있으면(`0.2.0-rc.0`) 시험판으로 표시한다. 이어서 세 OS에서 배포된 주소를 `npx`로 실행해 확인한다.
4. 빈 폴더에서 README의 명령을 실행해 화면이 뜨는지 확인한다.

## 문제가 생기면

- **검사 실패:** release는 만들어지지 않는다. 고쳐서 병합한 뒤 태그를 지우고 새 커밋에 다시 만든다.
- **배포한 버전에 문제가 있음:** 같은 버전의 파일을 바꾸지 않는다. 이미 실행한 사용자는 `npx` 캐시의 옛 파일을 계속 쓰기 때문이다. 새 버전을 배포한다.
