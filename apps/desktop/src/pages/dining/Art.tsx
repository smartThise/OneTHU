// 本地矢量插图，避免为菜单记录配上不对应实物的照片。
export function Bowl() {
  return (
    <svg className="fd-bowl" viewBox="0 0 228 158" fill="none" aria-hidden>
      <ellipse cx="120" cy="137" rx="85" ry="10" fill="#BD9864" opacity=".23" />
      <g stroke="#403226" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
        <path d="M34 74 Q45 132 98 138 L132 138 Q184 128 194 74" fill="#FFFDF3" />
        <path d="M39 91 Q120 133 190 91 M42 98 Q117 139 186 98" stroke="#458876" strokeWidth="3" />
        <ellipse cx="114" cy="73" rx="80" ry="29" fill="#FFECD1" />
        <ellipse cx="114" cy="77" rx="72" ry="22" fill="#DD763D" />
        <path d="M91 70Q66 35 46 49Q36 66 57 72Q49 53 71 70M68 64Q47 31 76 34Q91 35 98 58" fill="#77A85E" />
        <path d="M51 55 L85 76M71 44L89 69" stroke="#305C3B" />
        <path d="M129 69Q115 46 130 32L152 26Q139 51 163 74" fill="#FFD577" strokeWidth="7" />
        <path
          d="M129 69Q115 46 130 32L152 26Q139 51 163 74"
          fill="#FFD577"
          stroke="#FFD577"
          strokeWidth="3"
        />
        <path d="M140 30Q126 49 145 71M133 32Q121 52 137 68M148 29Q132 49 153 68" stroke="#BE6929" />
        <path d="M90 44L214 6L216 10L90 46ZM96 31L218 15L219 19L96 33Z" fill="#975435" />
        <path
          d="M104 79Q121 62 150 73T177 79M101 85Q123 70 147 79T171 86M101 92Q120 76 143 87T161 91"
          stroke="#FFD577"
          strokeWidth="4"
        />
        <path d="M65 83C44 62 79 42 98 52C113 51 124 69 109 81Q87 96 65 83Z" fill="#FFFEF7" />
        <ellipse cx="86" cy="68" rx="15" ry="12" fill="#FBB738" stroke="#D5832B" />
        <path
          d="M155 54L172 61L167 70L150 64Z M112 86L120 89L117 94L109 91Z M67 84L73 85L72 90L66 89Z M169 77L177 74L178 79L170 81Z"
          fill="#639C51"
          strokeWidth="1.4"
        />
      </g>
      <g stroke="#B88148" strokeWidth="2.4" strokeLinecap="round">
        <path d="M51 31C39 22 58 18 49 8M67 24Q62 20 68 13" fill="none" />
        <path d="M21 39V53M14 46H28 M202 105V115M197 110H207" />
      </g>
    </svg>
  )
}

const flowers: Record<string, string> = {
  荷园: 'M12 17C6 13 9 6 12 3C15 6 18 13 12 17ZM12 17Q3 17 3 8Q7 9 9 12M12 17Q21 17 21 8Q17 9 15 12M3 20Q7 18 12 20T21 20',
  紫荆园:
    'M12 10C5 5 11-2 14 4Q15 6 12 10ZM10 12C3 16-1 7 5 7Q9 7 10 12ZM14 12C18 4 25 9 20 13Q18 15 14 12ZM11 14Q12 23 6 20Q2 16 11 14ZM13 14C22 13 21 22 16 20Q13 19 13 14Z',
  澜园: 'M3 9Q6 4 11 8T21 7 M3 14Q6 9 11 13T21 12 M3 19Q6 14 11 18T21 17',
  清芬园: 'M12 19Q5 12 12 4Q19 12 12 19ZM12 19Q2 19 2 9Q10 10 12 19ZM12 19Q22 19 22 9Q14 10 12 19Z',
  听涛园: 'M3 13H21M6 13A6 6 0 1 1 18 13M4 17H20M8 21H16M12 2V4M3 6L5 8M21 6L19 8',
  丁香园:
    'M5 20L16 9M9 16Q2 14 4 10Q9 10 9 16ZM9 16Q11 22 17 18Q16 14 9 16ZM14 10C7 8 13 1 16 6Q22 1 20 9Q24 14 17 13Q15 16 14 10Z',
  观畴园: 'M4 20H20M6 20V11M18 20V11M9 20V14H15V20M2 10Q9 9 12 4Q15 9 22 10ZM12 3V5',
  玉树园: 'M12 21V7M7 11L12 15L16 10M12 18C-2 18 4 8 7 8C9 0 17 2 17 8C24 10 22 19 12 18Z',
  芝兰园: 'M6 20Q4 9 14 3Q13 12 6 20ZM6 20Q13 10 21 12Q18 19 6 20ZM5 21Q2 14 3 10',
}
const paths: Record<string, string> = {
  star: 'M12 3L15 9L21.5 10L17 14.6L18 21L12 17.9L6 21L7 14.6L2.5 10L9 9Z',
  next: 'M9 6L15 12L9 18',
  back: 'M16 5L9 12L16 19',
  go: 'M4 12H20M14 6L20 12L14 18',
}
export function Mark({ name, on = false, size = 18 }: { name: string; on?: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={on ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={flowers[name] ?? paths[name]} />
    </svg>
  )
}
