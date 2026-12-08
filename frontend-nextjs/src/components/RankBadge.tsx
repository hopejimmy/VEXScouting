import { Badge } from '@/components/ui/badge';
import { gradeInfo, rankLabel } from '@/lib/grades';
import { cn } from '@/lib/utils';

/**
 * World skills rank with its grade ("MS #12"), coloured by grade. World ranks
 * are per grade, so the grade is what tells two #1s apart.
 */
export function RankBadge({ rank, grade, prefix = '', className, title }: {
  rank: number | null | undefined;
  grade?: string | null;
  prefix?: string;
  className?: string;
  title?: string;
}) {
  const info = gradeInfo(grade);
  const label = rankLabel(rank, grade);
  return (
    <Badge
      variant="secondary"
      title={info && rank != null ? `World skills rank #${rank} among ${info.label} teams${title ? ` · ${title}` : ''}` : title}
      className={cn(info && rank != null ? info.badgeClass : 'bg-blue-100 text-blue-700 border-blue-200', className)}
    >
      {rank != null && prefix ? `${prefix}${label}` : label}
    </Badge>
  );
}
