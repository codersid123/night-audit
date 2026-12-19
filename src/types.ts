export type GapStatus = 'Survived' | 'NoCoverage' | 'Killed';
	
	export interface Location {
	  line: number;
	  column: number;
	}
	
	export interface Gap {
	  file: string;
	  start: Location;
	  end: Location;
	  mutatorName: string;
	  replacement: string;
	  originalCode: string;
	  status: GapStatus;
	}
	
	export interface Case {
	  id: string;
	  commit: string;
	  commitTitle: string;
	  commitDate: string;
	  gaps: Gap[];
	}
	
	export interface CheckDetail {
	  name: string;
	  passed: boolean;
	  reason: string;
	}
	
	export interface JudgeResult {
	  passed: boolean;
	  checks: CheckDetail[];
	  gaps?: Gap[];
	}
	
	export type CaseStatus = 'pending' | 'running' | 'ready' | 'needs_human' | 'failed';
