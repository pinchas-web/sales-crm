/** משותף לטופס ולמסך הפגישות */
import type { AppState, Meeting, MeetingStatus } from '../../types';
import { israelToday } from '../../../api/_lib/meetings';

export interface FollowUpDraft { date: string; note: string }

export const STATUS_STYLE: Record<MeetingStatus, string> = {
  scheduled: 'bg-blue-50 text-blue-800 border-blue-300',
  held:      'bg-green-50 text-green-800 border-green-300',
  postponed: 'bg-amber-50 text-amber-800 border-amber-300',
  cancelled: 'bg-gray-100 text-gray-600 border-gray-300',
};

export function blankMeeting(state: AppState, id: string, preset?: Partial<Meeting>): Meeting {
  const now = new Date().toISOString();
  return {
    id, leadId: '', date: israelToday(), time: '10:00', durationMin: 60, status: 'scheduled',
    assignedTo: state.currentUserId, createdAt: now, updatedAt: now, ...preset,
  };
}

