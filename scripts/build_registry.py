#!/usr/bin/env python3
"""섬 대장 만들기.

인천 197곳 CSV(인천시 섬포털 목록 기준)와 유인섬 40곳 검수표를 읽어
lib/data/islands.js 를 만든다. 검수표의 '사람 등급'이 채워져 있으면 그 값을 쓰고,
비어 있으면 자동 판정(설계 5.2 R1~R9)을 쓴다.

쓰는 법: python3 -I scripts/build_registry.py data/인천섬_197개_자료현황.csv data/검수표.csv lib/data/islands.js
"""
import csv
import json
import sys
from collections import Counter

# 유인섬 40곳의 묶음. 묶음마다 대략의 좌표(단기예보 격자용)와 특보 구역 후보를 둔다.
# 모두 [가정]: Claude가 정한 값이고 자료 시험(T8, T9)으로 확인한다.
GROUPS = {
    'yeongjong': {'label': '영종·무의', 'lat': 37.47, 'lon': 126.42, 'warn': ['인천·경기북부앞바다', '서해중부앞바다']},
    'bukdo': {'label': '북도(신도·시도·모도·장봉도)', 'lat': 37.52, 'lon': 126.42, 'warn': ['인천·경기북부앞바다', '서해중부앞바다']},
    'seeodo': {'label': '세어도', 'lat': 37.53, 'lon': 126.57, 'warn': ['인천·경기북부앞바다', '서해중부앞바다']},
    'ganghwa': {'label': '강화 본섬 쪽', 'lat': 37.70, 'lon': 126.45, 'warn': ['인천·경기북부앞바다', '서해중부앞바다']},
    'ganghwa_west': {'label': '강화 서도·석모 서쪽', 'lat': 37.70, 'lon': 126.25, 'warn': ['인천·경기북부앞바다', '서해중부앞바다']},
    'baengnyeong': {'label': '백령·대청·소청', 'lat': 37.85, 'lon': 124.75, 'warn': ['서해중부안쪽먼바다', '서해중부바깥먼바다', '서해중부먼바다']},
    'yeonpyeong': {'label': '연평', 'lat': 37.64, 'lon': 125.70, 'warn': ['서해중부안쪽먼바다', '서해중부먼바다', '인천·경기북부앞바다']},
    'deokjeok': {'label': '덕적군도', 'lat': 37.20, 'lon': 126.10, 'warn': ['인천·경기남부앞바다', '서해중부앞바다', '서해중부안쪽먼바다']},
    'jawol': {'label': '자월·이작·승봉', 'lat': 37.22, 'lon': 126.28, 'warn': ['인천·경기남부앞바다', '서해중부앞바다']},
    'yeongheung': {'label': '영흥·선재·측도', 'lat': 37.25, 'lon': 126.48, 'warn': ['인천·경기남부앞바다', '서해중부앞바다']},
}
GROUP_OF = {
    '영종용유도': 'yeongjong', '대무의도': 'yeongjong', '소무의도': 'yeongjong', '운염도': 'yeongjong',
    '세어도': 'seeodo',
    '강화도': 'ganghwa', '황산도': 'ganghwa', '동검도': 'ganghwa', '교동도': 'ganghwa',
    '석모도': 'ganghwa_west', '서검도': 'ganghwa_west', '미법도': 'ganghwa_west', '주문도': 'ganghwa_west',
    '볼음도': 'ganghwa_west', '아차도': 'ganghwa_west', '말도': 'ganghwa_west',
    '시도': 'bukdo', '신도': 'bukdo', '모도': 'bukdo', '장봉도': 'bukdo',
    '백령도': 'baengnyeong', '대청도': 'baengnyeong', '소청도': 'baengnyeong',
    '덕적도': 'deokjeok', '소야도': 'deokjeok', '문갑도': 'deokjeok', '백아도': 'deokjeok', '울도': 'deokjeok',
    '굴업도': 'deokjeok', '지도': 'deokjeok', '선갑도': 'deokjeok',
    '영흥도': 'yeongheung', '선재도': 'yeongheung', '측도': 'yeongheung',
    '자월도': 'jawol', '대이작도': 'jawol', '소이작도': 'jawol', '승봉도': 'jawol',
    '연평도': 'yeonpyeong', '소연평도': 'yeonpyeong',
}

# 공단 기항지 이름 후보 [추정]: 검수표의 기항지 칸을 바탕으로 Claude가 적은 이름 조각.
# 연결표(6.3)를 만들 때 기항지 이름과 맞춰 보는 데만 쓴다. 사람 확인 전에는 후보일 뿐이다.
PORT_HINTS = {
    '신도': ['신도'], '장봉도': ['장봉'], '시도': ['신도'], '모도': ['신도'],
    '영종용유도': ['삼목'],
    '백령도': ['백령', '용기포'], '대청도': ['대청'], '소청도': ['소청'],
    '덕적도': ['덕적', '진리'], '소야도': ['소야'], '문갑도': ['문갑'], '백아도': ['백아'], '울도': ['울도'],
    '굴업도': ['굴업'], '지도': ['지도'],
    '자월도': ['자월'], '대이작도': ['이작', '대이작'], '소이작도': ['이작', '소이작'], '승봉도': ['승봉'],
    '연평도': ['연평', '대연평'], '소연평도': ['소연평'],
    '서검도': ['서검'], '미법도': ['미법'], '주문도': ['주문', '살곶이'], '볼음도': ['볼음'], '아차도': ['아차'],
    '석모도': ['하리'], '강화도': ['선수', '외포'],
}
# 이어진 섬 경유 (R7). 검수표 '거치는 섬'에서 [확인]된 것만.
VIA = {'시도': '신도', '모도': '신도'}

GRADE_LABEL = {0: '미확인', 1: '다리로 육지와 이어짐', 2: '정기 여객선', 3: '정기 여객선 없음, 다른 정기 방법', 4: '대중교통으로 갈 방법 없음', 5: '출입 제한'}


def auto_grade(row):
    inhabited = row['유무인'] == '유인'
    mgmt = row['관리유형']
    land = row['육지연결']
    ferry = row['여객선']
    if not inhabited and mgmt == '절대보전':
        return 5, 'R1', '무인, 관리유형 절대보전', []
    # R2: 특정도서 목록을 받기 전에는 건너뜀
    if not inhabited:
        return 4, 'R3', f'무인, 관리유형 {mgmt or "빈칸"}', []
    if land == '연결':
        methods = [{'type': 'bridge'}]
        if ferry.startswith('운항'):
            methods.append({'type': 'ferry_also'})
        return 1, 'R4', '유인, 육지연결 "연결"', methods
    if land == '미연결(노두길)':
        return 3, 'R5', '유인, 육지연결 "미연결(노두길)"', [{'type': 'tidal_road'}]
    if ferry == '운항':
        return 2, 'R6', '유인, 육지 미연결, 여객선 운항', [{'type': 'ferry_direct'}]
    if ferry.startswith('운항(연도'):
        return 2, 'R7', '유인, 육지 미연결, 이어진 섬에 여객선 운항', [{'type': 'ferry_via_linked_island'}]
    if ferry == '미운항':
        return 4, 'R8', '유인, 여객선 미운항 (사람 검수 필요)', []
    return 0, 'R9', '규칙에 맞는 항목 없음', []


def strip_mark(s):
    return (s or '').strip()


def main(src, review, out):
    rows = list(csv.DictReader(open(src, encoding='utf-8-sig')))
    reviews = {r['섬_ID']: r for r in csv.DictReader(open(review, encoding='utf-8-sig'))}
    islands = []
    counts = Counter()
    for r in rows:
        g, rule, reason, methods = auto_grade(r)
        name = r['섬_이름']
        rev = reviews.get(r['섬_ID'])
        human = None
        if rev and strip_mark(rev.get('사람 등급')):
            digits = ''.join(ch for ch in rev['사람 등급'] if ch.isdigit())
            if digits:
                human = int(digits[0])
        grade = human if human is not None else g
        if grade == 2 and name in VIA:
            methods = [{'type': 'ferry_via_linked_island', 'via': VIA[name]}]
        counts[grade] += 1
        group = GROUP_OF.get(name) if r['유무인'] == '유인' else None
        gi = GROUPS.get(group) if group else None
        lat = float(r['위도']) if r['위도'] else (gi['lat'] if gi else None)
        lon = float(r['경도']) if r['경도'] else (gi['lon'] if gi else None)
        item = {
            'island_id': r['섬_ID'],
            'id_source': r['목록_출처'] and '인천시 섬포털 목록' or '인천시 섬포털 목록',
            'name': name,
            'aliases': ['영종도', '용유도'] if name == '영종용유도' else (['대연평도'] if name == '연평도' else []),
            'sido': '인천',
            'sigungu': r['시군구_원본'],
            'eupmyeondong': r['읍면동'] or None,
            'inhabited': r['유무인'] == '유인',
            'management_type': r['관리유형'] or None,
            'land_link': r['육지연결'] or None,
            'ferry_raw': r['여객선'] or None,
            'access_grade': grade,
            'grade_label': GRADE_LABEL[grade],
            'access_methods': methods,
            'grade_reason': (f'사람 검수 {human}등급' if human is not None else f'{rule}: {reason}'),
            'grade_by': '사람' if human is not None else '자동',
            'auto_grade': g,
            'sea_zone': {'mid_sea': '12A20000', 'mid_sea_name': '서해중부', 'warn_zones': gi['warn'] if gi else [],
                         'lat': lat, 'lon': lon,
                         'coord_note': ('CSV 좌표' if r['위도'] else ('묶음 대략 좌표 [가정]' if gi else None)),
                         'basis': '[가정] Claude가 정한 값, 자료 시험 T7~T9로 확인'},
            'port_hints': PORT_HINTS.get(name, []),
            'group': gi['label'] if gi else None,
            'review': None,
            'checked_at': None,
        }
        if rev:
            item['review'] = {k: strip_mark(rev.get(k)) or None for k in ['가는 방법', '거치는 섬', '기항지', '출입 조건', '확인처', '메모']}
            item['checked_at'] = strip_mark(rev.get('확인한 날')) or None
        islands.append(item)
    header = ('// 자동 생성 파일: scripts/build_registry.py 로 만든다. 손으로 고치지 않는다.\n'
              '// 원본: 인천섬_197개_자료현황.csv (인천시 섬포털 목록 기준), 인천유인섬40 검수표 초안 v0.1\n')
    with open(out, 'w', encoding='utf-8') as f:
        f.write(header)
        # 크기를 줄이려고 반복되는 값(바다 구역, 출처, 등급 설명)은 표로 빼고 불러올 때 되붙인다.
        zones, zkey = [], {}
        labels = sorted({i['grade_label'] for i in islands})
        sources = sorted({i['id_source'] for i in islands})
        for i in islands:
            z = json.dumps(i['sea_zone'], ensure_ascii=False, sort_keys=True)
            if z not in zkey:
                zkey[z] = len(zones); zones.append(i['sea_zone'])
            i['sea_zone'] = zkey[z]
            i['grade_label'] = labels.index(i['grade_label'])
            i['id_source'] = sources.index(i['id_source'])
            for k in [k for k, v in i.items() if v is None or v == []]:
                del i[k]
        dump = lambda v: json.dumps(v, ensure_ascii=False, separators=(',', ':'))
        # 바다 구역은 [특보구역 묶음 번호, 위도, 경도, 좌표 설명 번호] 로 줄여 쓴다.
        warns = sorted({dump(z['warn_zones']) for z in zones})
        notes = sorted({dump(z['coord_note']) for z in zones})
        assert len({(z['mid_sea'], z['mid_sea_name'], z['basis']) for z in zones}) == 1
        z0 = zones[0]
        f.write('const WARNS = [' + ','.join(warns) + '];\n')
        f.write('const NOTES = [' + ','.join(notes) + '];\n')
        f.write('const ZONES = ' + dump([[warns.index(dump(z['warn_zones'])), z['lat'], z['lon'], notes.index(dump(z['coord_note']))] for z in zones])
                + '.map(([w, lat, lon, n]) => ({ mid_sea: ' + dump(z0['mid_sea']) + ', mid_sea_name: ' + dump(z0['mid_sea_name'])
                + ', warn_zones: WARNS[w], lat, lon, coord_note: NOTES[n], basis: ' + dump(z0['basis']) + ' }));\n')
        f.write('const LABELS = ' + dump(labels) + ';\n')
        f.write('const SOURCES = ' + dump(sources) + ';\n')
        f.write('const KEYS = ' + dump(['eupmyeondong', 'management_type', 'land_link', 'ferry_raw', 'access_methods', 'port_hints', 'group', 'review', 'checked_at', 'aliases']) + ';\n')
        # 배포 도구로 올리기 쉽게 섬 자료를 4개 파일로 나눈다.
        import os
        n_parts = 4
        size = -(-len(islands) // n_parts)
        names = []
        for p in range(n_parts):
            part = islands[p * size:(p + 1) * size]
            fn = f'islands_raw_{p + 1}.js'
            names.append(fn)
            with open(os.path.join(os.path.dirname(out), fn), 'w', encoding='utf-8') as g:
                g.write(header + 'export default [\n' + ',\n'.join(dump(i) for i in part) + '\n];\n')
        for k, fn in enumerate(names):
            f.write(f"import RAW{k + 1} from './{fn}';\n")
        f.write('const RAW = [' + ', '.join(f'...RAW{k + 1}' for k in range(n_parts)) + '];\n')
        f.write('export const ISLANDS = RAW.map((i) => {\n'
                '  const o = { ...i, sea_zone: ZONES[i.sea_zone], grade_label: LABELS[i.grade_label], id_source: SOURCES[i.id_source] };\n'
                '  for (const k of KEYS) if (!(k in o)) o[k] = k === \'aliases\' || k === \'port_hints\' || k === \'access_methods\' ? [] : null;\n'
                '  return o;\n});\n')
        f.write('export const REGISTRY_META = ')
        json.dump({'count': len(islands), 'grade_counts': {str(k): v for k, v in sorted(counts.items())},
                   'source': '인천시 섬포털 목록 기준 197곳', 'review_sheet': '인천유인섬40-검수표-초안-v0.1'}, f, ensure_ascii=False)
        f.write(';\n')
    print(len(islands), dict(sorted(counts.items())))


if __name__ == '__main__':
    main(*sys.argv[1:4])
