import { describe, expect, it } from 'vitest'

import { IntroProps, PartType, VOProps } from '../base/showstyle/definitions/index.js'
import { parseIntro } from '../base/showstyle/sofie-editor-parsers/intro.js'
import { parseVO } from '../base/showstyle/sofie-editor-parsers/vo.js'
import { EditorIngestPart, EditorIngestPiece } from '../code-copy/rundown-editor/index.js'
import { ObjectType } from '../common/definitions/objects.js'

function videoPiece(id: string, fileName?: string): EditorIngestPiece {
	return {
		id,
		objectType: ObjectType.Video,
		objectTime: 0,
		duration: 10000,
		clipName: '',
		attributes: fileName ? { fileName } : {},
	}
}

function introVideoPiece(id: string, fileName?: string): EditorIngestPiece {
	return {
		id,
		objectType: ObjectType.Video,
		objectTime: 0,
		duration: 5000,
		clipName: '',
		attributes: { playLayer: 'effects', ...(fileName ? { fileName } : {}) },
	}
}

function makePart(pieces: EditorIngestPiece[], type = 'syn'): EditorIngestPart {
	return {
		segmentId: 'seg',
		externalId: 'part1',
		rank: 0,
		name: 'Story',
		type,
		float: false,
		script: '',
		pieces,
	}
}

describe('duplicated pieces from preset-copy bug (blank seeded copy ranks first)', () => {
	it('parseVO uses the filled duplicate instead of invalidating the part', () => {
		const result = parseVO(
			makePart([videoPiece('seeded-blank'), videoPiece('cloned-filled', 'clips/26-01-05/syn.mp4')])
		)

		expect(result.type).toBe(PartType.VO)
		expect((result.payload as VOProps).clipProps.fileName).toBe('clips/26-01-05/syn.mp4')
	})

	it('parseVO still uses the first copy when it is the filled one', () => {
		const result = parseVO(
			makePart([videoPiece('cloned-filled', 'clips/26-01-05/syn.mp4'), videoPiece('seeded-blank')])
		)

		expect(result.type).toBe(PartType.VO)
		expect((result.payload as VOProps).clipProps.fileName).toBe('clips/26-01-05/syn.mp4')
	})

	it('parseVO invalidates when every copy is blank', () => {
		const result = parseVO(makePart([videoPiece('a'), videoPiece('b')]))

		expect(result.type).not.toBe(PartType.VO)
	})

	it('parseIntro uses the filled duplicate overlay', () => {
		const result = parseIntro(
			makePart(
				[introVideoPiece('seeded-blank'), introVideoPiece('cloned-filled', 'assets/intro_michal.mov')],
				'intro'
			)
		)

		expect(result.type).toBe(PartType.Intro)
		expect((result.payload as IntroProps).clipProps.fileName).toBe('assets/intro_michal.mov')
	})
})
